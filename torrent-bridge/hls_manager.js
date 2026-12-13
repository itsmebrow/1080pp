const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { withRangeUrl } = require('./media_inspector');

const SEGMENT_SECONDS = 12;
const MAX_CONCURRENT_FFMPEG = 2;
const SESSION_IDLE_MS = 3 * 60 * 1000;

class HlsManager {
  constructor(cacheDir) {
    this.hlsRoot = path.join(cacheDir, 'hls');
    fs.mkdirSync(this.hlsRoot, { recursive: true });
    this.sessions = new Map();
    this.activeProcs = new Set();
    setInterval(() => this.cleanupIdle(), 60 * 1000).unref();
  }

  getOrCreateSession({ sessionKey, fileOrPath, duration, videoCodec, audioStreamIndex }) {
    const existing = this.sessions.get(sessionKey);
    if (existing) {
      existing.lastAccess = Date.now();
      return existing;
    }
    const dir = path.join(this.hlsRoot, sessionKey.replace(/[^a-zA-Z0-9_-]/g, '_'));
    fs.mkdirSync(dir, { recursive: true });
    const session = {
      sessionKey,
      fileOrPath,
      duration: Number(duration),
      videoCodec: String(videoCodec || 'h264').toLowerCase(),
      audioStreamIndex: Number(audioStreamIndex),
      dir,
      lastAccess: Date.now(),
      inFlightSegments: new Map(),
    };
    this.sessions.set(sessionKey, session);
    return session;
  }

  buildVodPlaylist(session) {
    session.lastAccess = Date.now();
    const total = Math.max(1, session.duration);
    const lines = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      `#EXT-X-TARGETDURATION:${SEGMENT_SECONDS}`,
      '#EXT-X-MEDIA-SEQUENCE:0',
      '#EXT-X-PLAYLIST-TYPE:VOD',
    ];
    let pos = 0;
    let idx = 0;
    while (pos < total - 0.05) {
      const segDur = Math.min(SEGMENT_SECONDS, Math.max(0.25, total - pos));
      lines.push(`#EXTINF:${segDur.toFixed(3)},`);
      lines.push(`seg_${String(idx).padStart(5, '0')}.ts`);
      pos += SEGMENT_SECONDS;
      idx += 1;
    }
    lines.push('#EXT-X-ENDLIST');
    return lines.join('\n') + '\n';
  }

  async getSegmentBuffer(session, segIndex, prefetchNext = true) {
    session.lastAccess = Date.now();
    const segName = `seg_${String(segIndex).padStart(5, '0')}.ts`;
    const segPath = path.join(session.dir, segName);
    if (fs.existsSync(segPath)) {
      if (prefetchNext) this._prefetchNextSegment(session, segIndex);
      return fs.promises.readFile(segPath);
    }
    if (session.inFlightSegments.has(segIndex)) {
      return session.inFlightSegments.get(segIndex);
    }

    const startSec = segIndex * SEGMENT_SECONDS;
    const segDur = Math.min(SEGMENT_SECONDS, Math.max(0.25, session.duration - startSec));

    const job = this._renderSegment(session, startSec, segDur, segPath)
      .then((buf) => {
        if (prefetchNext) this._prefetchNextSegment(session, segIndex);
        return buf;
      })
      .finally(() => {
        session.inFlightSegments.delete(segIndex);
      });
    session.inFlightSegments.set(segIndex, job);
    return job;
  }

  _prefetchNextSegment(session, segIndex) {
    const nextIdx = segIndex + 1;
    if (nextIdx * SEGMENT_SECONDS >= session.duration) return;
    const nextPath = path.join(session.dir, `seg_${String(nextIdx).padStart(5, '0')}.ts`);
    if (fs.existsSync(nextPath) || session.inFlightSegments.has(nextIdx)) return;
    if (this.activeProcs.size >= MAX_CONCURRENT_FFMPEG) return;
    this.getSegmentBuffer(session, nextIdx, false).catch(() => {});
  }

  async _waitForSlot() {
    while (this.activeProcs.size >= MAX_CONCURRENT_FFMPEG) {
      await new Promise((r) => setTimeout(r, 120));
    }
  }

  async _renderSegment(session, startSec, segDur, segPath) {
    await this._waitForSlot();
    const copyVideo = ['h264', 'avc', 'avc1'].includes(session.videoCodec);
    const vArgs = copyVideo
      ? ['-c:v', 'copy']
      : ['-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-crf', '25'];

    return withRangeUrl(session.fileOrPath, (inputTarget) => new Promise((resolve, reject) => {
      const args = [
        '-hide_banner',
        '-loglevel', 'error',
        '-fflags', '+genpts',
        '-analyzeduration', '200000',
        '-probesize', '65536',
        '-ss', String(startSec.toFixed(3)),
        '-t', String(segDur.toFixed(3)),
        '-i', inputTarget,
        '-map', '0:v:0',
        '-map', `0:${session.audioStreamIndex}`,
        ...vArgs,
        '-c:a', 'aac',
        '-ar', '48000',
        '-ac', '2',
        '-b:a', '128k',
        '-af', 'aresample=async=1',
        '-output_ts_offset', String(startSec.toFixed(3)),
        '-muxdelay', '0',
        '-f', 'mpegts',
        'pipe:1',
      ];

      const ff = spawn('ffmpeg', args);
      this.activeProcs.add(ff);
      const chunks = [];
      let errText = '';
      const timer = setTimeout(() => {
        try { ff.kill('SIGKILL'); } catch {}
      }, 35000);

      ff.stdout.on('data', (d) => chunks.push(d));
      ff.stderr.on('data', (d) => { errText += d.toString(); });
      ff.on('error', (err) => {
        clearTimeout(timer);
        this.activeProcs.delete(ff);
        reject(err);
      });
      ff.on('close', async (code) => {
        clearTimeout(timer);
        this.activeProcs.delete(ff);
        const buf = Buffer.concat(chunks);
        if (buf.length > 0 && code === 0) {
          try { await fs.promises.writeFile(segPath, buf); } catch {}
          resolve(buf);
        } else {
          reject(new Error(`FFmpeg segment failed (${code}): ${errText.slice(0, 180)}`));
        }
      });
    }));
  }

  destroySession(sessionKey) {
    const s = this.sessions.get(sessionKey);
    if (!s) return;
    this.sessions.delete(sessionKey);
    try { fs.rmSync(s.dir, { recursive: true, force: true }); } catch {}
  }

  cleanupIdle() {
    const now = Date.now();
    for (const [k, s] of this.sessions.entries()) {
      if (now - s.lastAccess > SESSION_IDLE_MS) {
        this.destroySession(k);
      }
    }
  }
}

module.exports = { HlsManager, SEGMENT_SECONDS };
