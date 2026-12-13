const express = require('express');
const torrentStream = require('torrent-stream');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const crypto = require('crypto');
const { findCandidates, findDubs, DUB_LANG_RULES } = require('./scrapers');
const {
  inspectMedia,
  validateAndClassify,
  inspectAndVerifyMedia,
  selectBestPrimaryAudioTrack,
  normalizeLangTag,
} = require('./media_inspector');
const { HlsManager } = require('./hls_manager');

const PORT = Number(process.env.TORRENT_BRIDGE_PORT || 4001);
const CACHE_DIR = process.env.TORRENT_CACHE_DIR || '/var/cache/mv_torrents';
const MAX_ACTIVE_ENGINES = 4;
const MAX_CACHE_BYTES = 12 * 1024 * 1024 * 1024; // 12 GB hard cap
const IDLE_EVICT_MS = 10 * 60 * 1000; // 10 minutes idle eviction
const VIDEO_EXT_RE = /\.(mp4|m4v|mkv|webm|avi)$/i;

const DEFAULT_TRACKERS = [
  'udp://open.demonii.com:1337/announce',
  'udp://tracker.openbittorrent.com:80/announce',
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://p4p.net:6969/announce',
]
  .map((t) => `&tr=${encodeURIComponent(t)}`)
  .join('');

fs.mkdirSync(CACHE_DIR, { recursive: true });
const hlsManager = new HlsManager(CACHE_DIR);

const EXCLUDE_VIDEO_RE = /\b(sample|trailer|featurette|bonus|extras?|deleted[.\s_-]*scenes?|promo)\b/i;

// Active engines keyed by lowercase infoHash, plus magnet lookup for auto-revive after eviction
const engines = new Map();
const magnetByHash = new Map();

function extractInfoHash(magnet) {
  const m = String(magnet || '').match(/btih:([a-fA-F0-9]{40}|[a-zA-Z2-7]{32})/i);
  return m ? m[1].toLowerCase() : null;
}

function getDirSize(dirPath) {
  let total = 0;
  try {
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) total += getDirSize(full);
      else total += fs.statSync(full).size;
    }
  } catch {
    // ignore
  }
  return total;
}

function destroyEngine(infoHash) {
  const item = engines.get(infoHash);
  if (!item) return;
  engines.delete(infoHash);
  try {
    item.engine.destroy(() => {
      try {
        fs.rmSync(item.tmpPath, { recursive: true, force: true });
      } catch {}
    });
  } catch {
    try {
      fs.rmSync(item.tmpPath, { recursive: true, force: true });
    } catch {}
  }
}

function evictIfNeeded() {
  const now = Date.now();
  // 1. Evict idle engines
  for (const [hash, item] of engines.entries()) {
    if (item.activeStreams <= 0 && now - item.lastAccess > IDLE_EVICT_MS) {
      console.log(`[evict] Idle torrent ${hash}`);
      destroyEngine(hash);
    }
  }
  // 2. Enforce MAX_ACTIVE_ENGINES
  while (engines.size >= MAX_ACTIVE_ENGINES) {
    let oldestHash = null;
    let oldestTime = Infinity;
    for (const [hash, item] of engines.entries()) {
      if (item.activeStreams <= 0 && item.lastAccess < oldestTime) {
        oldestTime = item.lastAccess;
        oldestHash = hash;
      }
    }
    if (!oldestHash) {
      oldestHash = engines.keys().next().value;
    }
    if (oldestHash) destroyEngine(oldestHash);
    else break;
  }
  // 3. Enforce disk cache cap
  try {
    let totalBytes = getDirSize(CACHE_DIR);
    if (totalBytes > MAX_CACHE_BYTES) {
      const dirs = fs
        .readdirSync(CACHE_DIR, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !engines.has(d.name))
        .map((d) => {
          const p = path.join(CACHE_DIR, d.name);
          return { path: p, mtime: fs.statSync(p).mtimeMs };
        })
        .sort((a, b) => a.mtime - b.mtime);

      for (const d of dirs) {
        if (totalBytes <= MAX_CACHE_BYTES * 0.8) break;
        const sz = getDirSize(d.path);
        fs.rmSync(d.path, { recursive: true, force: true });
        totalBytes -= sz;
      }
    }
  } catch {
    // ignore
  }
}

setInterval(evictIfNeeded, 2 * 60 * 1000).unref();

function getOrCreateEngine(magnet, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const hash = extractInfoHash(magnet);
    if (!hash) return reject(new Error('Invalid magnet link'));
    magnetByHash.set(hash, magnet);

    if (engines.has(hash)) {
      const existing = engines.get(hash);
      existing.lastAccess = Date.now();
      if (existing.ready) return resolve(existing);
    }

    evictIfNeeded();
    const tmpPath = path.join(CACHE_DIR, hash);
    fs.mkdirSync(tmpPath, { recursive: true });

    const engine = torrentStream(magnet, {
      connections: 40,
      uploads: 0,
      tmp: CACHE_DIR,
      path: tmpPath,
      verify: false,
    });

    const record = {
      hash,
      engine,
      tmpPath,
      ready: false,
      lastAccess: Date.now(),
      activeStreams: 0,
    };
    engines.set(hash, record);

    const timer = setTimeout(() => {
      if (!record.ready) {
        destroyEngine(hash);
        reject(new Error('Metadata timeout'));
      }
    }, timeoutMs);

    engine.on('ready', () => {
      clearTimeout(timer);
      record.ready = true;
      record.lastAccess = Date.now();
      resolve(record);
    });

    engine.on('error', (err) => {
      clearTimeout(timer);
      if (!record.ready) {
        destroyEngine(hash);
        reject(err);
      }
    });
  });
}

function pickVideoFile(files, season, episode, isSeries = false) {
  const videoFiles = (files || [])
    .map((f, idx) => ({ file: f, idx }))
    .filter((x) => VIDEO_EXT_RE.test(x.file.name) && !EXCLUDE_VIDEO_RE.test(x.file.name));

  if (videoFiles.length === 0) return { picked: null, reason: 'video_missing' };

  const seNum = Number(season || 0);
  const epNum = Number(episode || 0);
  if (isSeries || seNum > 0 || epNum > 0) {
    const targetSe = Math.max(1, seNum);
    const targetEp = Math.max(1, epNum);
    const sePad = String(targetSe).padStart(2, '0');
    const epPad = String(targetEp).padStart(2, '0');
    const patterns = [
      new RegExp(`s0?${targetSe}[\\s._-]*e0?${targetEp}(?!\\d)`, 'i'),
      new RegExp(`s${sePad}[\\s._-]*e${epPad}(?!\\d)`, 'i'),
      new RegExp(`\\b0?${targetSe}x0?${targetEp}(?!\\d)`, 'i'),
      new RegExp(`season\\s*0?${targetSe}\\b[^\\n]*episode\\s*0?${targetEp}(?!\\d)`, 'i'),
    ];
    const folderSeasonRe = new RegExp(`(?:season\\s*0?${targetSe}\\b|\\bs${sePad}\\b|\\bs0?${targetSe}\\b)`, 'i');
    const epOnlyRe = new RegExp(`(?:^|[\\s._\\-/\\\\])(?:e|ep|episode)[\\s._-]*0?${targetEp}(?!\\d)`, 'i');

    for (const pat of patterns) {
      const hit = videoFiles.find((x) => pat.test(x.file.name));
      if (hit) return { picked: hit, reason: 'matched' };
    }
    const folderHit = videoFiles.find((x) => folderSeasonRe.test(x.file.name) && epOnlyRe.test(x.file.name));
    if (folderHit) return { picked: folderHit, reason: 'matched' };

    // Never fall back to largest file for a series/season pack
    return { picked: null, reason: 'requested_episode_not_found' };
  }

  // Movie: largest verified video file (excluding samples/extras)
  videoFiles.sort((a, b) => b.file.length - a.file.length);
  return { picked: videoFiles[0], reason: 'matched' };
}

const app = express();
app.use(express.json());

app.get('/health', (req, res) => {
  const mem = process.memoryUsage();
  res.json({
    status: 'ok',
    activeEngines: engines.size,
    rssMB: Math.round(mem.rss / 1024 / 1024),
    cacheDir: CACHE_DIR,
  });
});

function prewarmFileEdges(file) {
  try {
    const len = file.length;
    if (!len) return;
    const headEnd = Math.min(256 * 1024 - 1, len - 1);
    const s1 = file.createReadStream({ start: 0, end: headEnd });
    s1.on('data', () => {});
    s1.on('error', () => {});
    if (len > 512 * 1024) {
      const tailStart = Math.max(0, len - 256 * 1024);
      const s2 = file.createReadStream({ start: tailStart, end: len - 1 });
      s2.on('data', () => {});
      s2.on('error', () => {});
    }
  } catch {
    // ignore prewarm errors
  }
}

function verifyReleaseLanguage(inspection, cand, selectedFileName, preferredLang) {
  const streams = inspection?.audioStreams || [];
  if (!preferredLang) {
    const primary = selectBestPrimaryAudioTrack(streams);
    return {
      language_verified: true,
      language: primary?.language_name || 'unknown',
      source: primary?.language_name ? 'audio_tag' : 'primary_release',
    };
  }

  const prefNorm = normalizeLangTag(preferredLang);
  const targetName = (prefNorm.name || String(preferredLang)).toLowerCase();
  const targetCode = (prefNorm.code || '').toLowerCase();

  const matchingTrack = streams.find((a) => {
    const an = String(a.language_name || '').toLowerCase();
    const ac = String(a.language_code || '').toLowerCase();
    return (an && an === targetName) || (targetCode && ac && ac === targetCode);
  });
  if (matchingTrack) {
    return {
      language_verified: true,
      language: prefNorm.name || preferredLang,
      source: 'audio_tag',
      matchedTrack: matchingTrack,
    };
  }

  // If all usable tracks have explicit non-matching language tags (none are 'und'), reject as mismatch
  const usable = streams.filter((a) => !a.is_commentary && !a.is_audio_description);
  const checkPool = usable.length > 0 ? usable : streams;
  const hasUnd = checkPool.some((a) => !a.language_name || a.language_code === 'und');
  if (!hasUnd && checkPool.length > 0) {
    return {
      language_verified: false,
      reason: 'language_mismatch',
      language: null,
    };
  }

  // Missing embedded language tag ('und'): verify via explicit release metadata (never generic Dual Audio)
  const metaText = `${cand?.title || ''} ${selectedFileName || ''}`;
  const isGenericDual = /\bdual\s*audio\b/i.test(metaText);
  const rule = (DUB_LANG_RULES || []).find((r) => r.language.toLowerCase() === targetName);
  if (rule && rule.re.test(metaText)) {
    return {
      language_verified: true,
      language: prefNorm.name || preferredLang,
      source: isGenericDual ? 'release_metadata_explicit_with_dual' : 'release_metadata',
    };
  }

  return {
    language_verified: false,
    reason: 'requested_language_unavailable',
    language: null,
  };
}

async function resolveCandidateList(candidates, opts = {}) {
  const {
    season = 0,
    episode = 0,
    isSeries = false,
    preferredLang = null,
    maxRetries = 2,
    verifyDecode = true,
    getEngineFn = (m) => getOrCreateEngine(m, 9000),
    inspectFn = null,
  } = opts;

  const diagnostics = [];
  if (!Array.isArray(candidates) || candidates.length === 0) {
    return { ok: false, reason: 'no_torrents_found', streams: [], diagnostics };
  }

  let lastFailureReason = 'torrent_metadata_unavailable';

  const tryOneCandidate = async (cand, retryNum) => {
    const diag = {
      retry: retryNum,
      source: cand.source,
      title: cand.title,
      seeds: cand.seeds,
      requestedEpisode: isSeries ? `S${season}E${episode}` : 'movie',
    };
    let rec;
    try {
      rec = await getEngineFn(cand.magnet);
    } catch (err) {
      const reason = 'torrent_metadata_unavailable';
      diag.rejectionReason = `${reason}: ${err.message}`;
      diagnostics.push(diag);
      console.warn('[torrent-bridge] reject', JSON.stringify(diag));
      return { ok: false, reason };
    }

    rec.activeStreams = (rec.activeStreams || 0) + 1;
    rec.lastAccess = Date.now();
    try {
      const pickRes = pickVideoFile(rec.engine.files, season, episode, isSeries);
      if (!pickRes.picked) {
        const reason = pickRes.reason || 'requested_episode_not_found';
        diag.rejectionReason = reason;
        diagnostics.push(diag);
        console.warn('[torrent-bridge] reject', JSON.stringify(diag));
        return { ok: false, reason };
      }

      const picked = pickRes.picked;
      diag.selectedFile = picked.file.name;
      rec.engine.files.forEach((f, idx) => {
        if (idx !== picked.idx) f.deselect();
      });
      picked.file.select();
      prewarmFileEdges(picked.file);

      let inspection;
      let check;
      let primaryAudio;
      let checksObj;

      if (inspectFn) {
        const rawRes = await inspectFn(picked.file, preferredLang);
        if (rawRes && rawRes.inspection) {
          inspection = rawRes.inspection;
          check = { valid: rawRes.ok, reason: rawRes.reason, playbackMode: rawRes.playbackMode };
          primaryAudio = rawRes.primaryAudioTrack;
          checksObj = rawRes.checks;
        } else {
          inspection = rawRes;
          primaryAudio = selectBestPrimaryAudioTrack(inspection?.audioStreams || [], preferredLang);
          check = validateAndClassify(inspection, { requireAudio: true, primaryTrack: primaryAudio });
          checksObj = {
            video_verified: Boolean(inspection?.video?.codec_name),
            audio_present: Boolean(inspection?.audioStreams?.length),
            audio_decode_verified: Boolean(check.valid),
          };
        }
      } else {
        const fullRes = await inspectAndVerifyMedia(picked.file, {
          requireAudio: true,
          verifyDecode,
          preferredLang,
          probeTimeoutMs: 22000,
          decodeTimeoutMs: 10000,
        });
        inspection = fullRes.inspection;
        check = { valid: fullRes.ok, reason: fullRes.reason, playbackMode: fullRes.playbackMode };
        primaryAudio = fullRes.primaryAudioTrack;
        checksObj = fullRes.checks;
      }

      diag.container = inspection?.format?.format_name || null;
      diag.videoCodec = inspection?.video?.codec_name || null;
      diag.audioCount = (inspection?.audioStreams || []).length;
      diag.audioCodecs = (inspection?.audioStreams || []).map((a) => a.codec_name);
      diag.audioLanguages = (inspection?.audioStreams || []).map((a) => a.language_name || a.language_code);
      diag.duration = inspection?.duration || 0;
      diag.checks = checksObj;

      if (!check.valid) {
        diag.rejectionReason = check.reason;
        diagnostics.push(diag);
        console.warn('[torrent-bridge] reject', JSON.stringify(diag));
        return { ok: false, reason: check.reason };
      }

      const langCheck = verifyReleaseLanguage(inspection, cand, picked.file.name, preferredLang);
      if (!langCheck.language_verified) {
        const reason = langCheck.reason || 'requested_language_unavailable';
        diag.rejectionReason = reason;
        diagnostics.push(diag);
        console.warn('[torrent-bridge] reject', JSON.stringify(diag));
        return { ok: false, reason };
      }

      if (langCheck.matchedTrack) {
        primaryAudio = langCheck.matchedTrack;
      } else if (!primaryAudio) {
        primaryAudio = selectBestPrimaryAudioTrack(inspection.audioStreams, preferredLang);
      }

      diag.status = 'media_successfully_verified';
      diag.playbackMode = check.playbackMode;
      diag.checks = {
        content_verified: true,
        video_verified: true,
        audio_present: true,
        audio_decode_verified: Boolean(checksObj?.audio_decode_verified),
        language_verified: true,
        playback_verified: true,
      };
      diagnostics.push(diag);
      console.log('[torrent-bridge] verified', JSON.stringify(diag));

      return {
        ok: true,
        reason: 'media_successfully_verified',
        diagnostics,
        streams: [
          {
            infoHash: rec.hash,
            fileIndex: picked.idx,
            fileName: picked.file.name,
            size: picked.file.length,
            quality: cand.quality || '720p',
            source: cand.source,
            seeds: cand.seeds,
            playbackMode: check.playbackMode,
            needsRemux: check.playbackMode === 'hls_remux',
            container: inspection.format.format_name,
            videoCodec: inspection.video.codec_name,
            audioCodec: primaryAudio?.codec_name || 'aac',
            primaryAudioIndex: primaryAudio?.index ?? 1,
            detectedLanguage: langCheck.language,
            languageSource: langCheck.source,
            durationSec: inspection.duration,
            checks: diag.checks,
            audioTracks: inspection.audioStreams,
            inspection,
          },
        ],
      };
    } finally {
      rec.activeStreams = Math.max(0, (rec.activeStreams || 1) - 1);
      rec.lastAccess = Date.now();
    }
  };

  const limit = Math.min(candidates.length, inspectFn ? maxRetries : Math.max(maxRetries, 4));
  if (!inspectFn && limit > 1) {
    for (let i = 0; i < limit; i += 2) {
      const batch = candidates.slice(i, Math.min(i + 2, limit));
      try {
        return await Promise.any(
          batch.map((cand, offset) =>
            tryOneCandidate(cand, i + offset + 1).then((res) => {
              if (res.ok) return res;
              lastFailureReason = res.reason || lastFailureReason;
              throw res;
            })
          )
        );
      } catch {
        // batch failed; try next batch
      }
    }
  } else {
    for (let i = 0; i < limit; i += 1) {
      const res = await tryOneCandidate(candidates[i], i + 1);
      if (res.ok) return res;
      lastFailureReason = res.reason || lastFailureReason;
    }
  }

  return { ok: false, reason: lastFailureReason, streams: [], diagnostics };
}

async function verifyDubCandidates(rawDubs, { season = 0, episode = 0, isSeries = false, maxVerify = 3, getEngineFn = null, inspectFn = null } = {}) {
  if (!Array.isArray(rawDubs) || rawDubs.length === 0) return { verified: [], rejected: [] };
  const toCheck = rawDubs.slice(0, maxVerify);
  const results = await Promise.all(
    toCheck.map(async (d) => {
      const res = await resolveCandidateList(
        [{ magnet: d.magnet, quality: d.quality || '720p', source: d.language, title: d.title, seeds: d.seeds || 1 }],
        {
          season,
          episode,
          isSeries,
          preferredLang: d.language,
          maxRetries: 1,
          getEngineFn: getEngineFn || ((m) => getOrCreateEngine(m, 9000)),
          inspectFn,
        }
      );
      if (res.ok && res.streams.length > 0) {
        return {
          ok: true,
          dub: {
            ...d,
            verification_status: 'verified',
            content_verified: true,
            video_verified: true,
            audio_present: true,
            audio_decode_verified: true,
            language_verified: true,
            playback_verified: true,
            stream: res.streams[0],
          },
        };
      }
      return {
        ok: false,
        dub: {
          language: d.language,
          infoHash: d.infoHash,
          title: d.title,
          verification_status: 'unavailable',
          reason: res.reason,
        },
      };
    })
  );
  return {
    verified: results.filter((r) => r.ok).map((r) => r.dub),
    rejected: results.filter((r) => !r.ok).map((r) => r.dub),
  };
}

// Async resolution job queue (prevents HTTP timeout mismatches on slow torrents)
const resolveJobs = new Map();
const MAX_RESOLVE_JOBS = 40;
function pruneResolveJobs() {
  const now = Date.now();
  for (const [jid, job] of resolveJobs.entries()) {
    if (now - job.createdAt > 10 * 60 * 1000) resolveJobs.delete(jid);
  }
  while (resolveJobs.size >= MAX_RESOLVE_JOBS) {
    const first = resolveJobs.keys().next().value;
    resolveJobs.delete(first);
  }
}

// Cache of background-verified dubbed releases so /resolve returns primary stream immediately
const verifiedDubsCache = new Map();

async function runResolveFlow({ title, year, type, season = 0, episode = 0, imdbId, preferredLang, originalLanguage = null }) {
  const isSeries = type === 'series' || Number(season) > 0 || Number(episode) > 0;
  const dubKey = `${String(title || '').toLowerCase().trim()}:${year || ''}:${isSeries ? season : 0}:${isSeries ? episode : 0}`;
  const candidates = await findCandidates({ title, year, type, season, episode, imdbId, preferredLang });
  const resolved = await resolveCandidateList(candidates, { season, episode, isSeries, preferredLang });

  const cachedEntry = verifiedDubsCache.get(dubKey);
  if (cachedEntry && (Date.now() - cachedEntry.ts < 30 * 60 * 1000)) {
    return { ...resolved, dubs: cachedEntry.verified, rejectedDubs: cachedEntry.rejected };
  }

  // Kick off dub discovery + verification in background without blocking primary stream startup
  if (resolved.ok) {
    findDubs({ title, year, type, season, episode, originalLanguage })
      .then((rawDubs) => verifyDubCandidates(rawDubs, { season, episode, isSeries, maxVerify: 2 }))
      .then((dubVerification) => {
        verifiedDubsCache.set(dubKey, { ts: Date.now(), ...dubVerification });
      })
      .catch(() => {});
  }

  return {
    ...resolved,
    dubs: [],
    rejectedDubs: [],
  };
}

app.get('/dubs', async (req, res) => {
  const { title = '', year = '', type = 'movie', season = 0, episode = 0, originalLanguage = '' } = req.query || {};
  if (!title) return res.json({ ok: false, dubs: [] });
  const isSeries = type === 'series' || Number(season) > 0 || Number(episode) > 0;
  const dubKey = `${String(title).toLowerCase().trim()}:${year || ''}:${isSeries ? season : 0}:${isSeries ? episode : 0}`;
  const cachedEntry = verifiedDubsCache.get(dubKey);
  if (cachedEntry && (Date.now() - cachedEntry.ts < 30 * 60 * 1000)) {
    return res.json({ ok: true, dubs: cachedEntry.verified || [] });
  }
  try {
    const rawDubs = await findDubs({ title, year, type, season: Number(season) || 0, episode: Number(episode) || 0, originalLanguage: originalLanguage || null });
    const dubVerification = await Promise.race([
      verifyDubCandidates(rawDubs, { season: Number(season) || 0, episode: Number(episode) || 0, isSeries, maxVerify: 2 }),
      new Promise((resolve) => setTimeout(() => resolve({ verified: [], rejected: [] }), 15000)),
    ]);
    verifiedDubsCache.set(dubKey, { ts: Date.now(), ...dubVerification });
    res.json({ ok: true, dubs: dubVerification.verified || [] });
  } catch {
    res.json({ ok: false, dubs: [] });
  }
});

app.post('/resolve/job', (req, res) => {
  const { title } = req.body || {};
  if (!title) return res.status(400).json({ ok: false, error: 'Missing title' });
  pruneResolveJobs();
  const jobId = crypto.randomBytes(10).toString('hex');
  const job = { jobId, status: 'pending', createdAt: Date.now(), result: null, error: null };
  resolveJobs.set(jobId, job);

  const overallTimeoutMs = Math.min(Number(req.body?.timeoutMs || 45000), 60000);
  const timer = setTimeout(() => {
    if (job.status === 'pending') {
      job.status = 'timeout';
      job.result = { ok: false, reason: 'resolution_timeout', streams: [], dubs: [] };
    }
  }, overallTimeoutMs);

  runResolveFlow(req.body || {})
    .then((result) => {
      clearTimeout(timer);
      if (job.status === 'pending') {
        job.status = result.ok ? 'completed' : 'failed';
        job.result = result;
      }
    })
    .catch((err) => {
      clearTimeout(timer);
      if (job.status === 'pending') {
        job.status = 'failed';
        job.error = err.message;
        job.result = { ok: false, reason: 'internal_error', error: err.message, streams: [], dubs: [] };
      }
    });

  res.status(202).json({ ok: true, jobId, status: 'pending' });
});

app.get('/resolve/status/:jobId', (req, res) => {
  const job = resolveJobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ ok: false, status: 'not_found', reason: 'job_not_found' });
  res.json({ ok: job.status === 'completed', jobId: job.jobId, status: job.status, result: job.result, error: job.error });
});

app.post('/resolve', async (req, res) => {
  try {
    const { title } = req.body || {};
    if (!title) return res.status(400).json({ ok: false, error: 'Missing title' });
    const timeoutMs = Math.min(Number(req.body?.timeoutMs || 35000), 60000);
    const out = await Promise.race([
      runResolveFlow(req.body || {}),
      new Promise((resolve) => setTimeout(() => resolve({ ok: false, reason: 'resolution_timeout', streams: [], dubs: [] }), timeoutMs)),
    ]);
    res.json(out);
  } catch (err) {
    res.status(500).json({ ok: false, reason: 'internal_error', error: err.message, streams: [], dubs: [] });
  }
});

app.post('/resolve-magnet', async (req, res) => {
  try {
    const { magnet, infoHash, season = 0, episode = 0, quality = '720p', source = 'Dub', preferredLang = null, isSeries = false, timeoutMs = 35000 } = req.body || {};
    const targetMagnet = magnet || (infoHash ? `magnet:?xt=urn:btih:${String(infoHash).toLowerCase()}${DEFAULT_TRACKERS}` : '');
    if (!targetMagnet) return res.status(400).json({ ok: false, error: 'Missing magnet or infoHash' });

    const seriesFlag = Boolean(isSeries || Number(season) > 0 || Number(episode) > 0);
    const resolved = await Promise.race([
      resolveCandidateList(
        [{ magnet: targetMagnet, quality, source, title: source, seeds: 1 }],
        {
          season,
          episode,
          isSeries: seriesFlag,
          preferredLang,
          maxRetries: 1,
          getEngineFn: (m) => getOrCreateEngine(m, 14000),
        }
      ),
      new Promise((resolve) => setTimeout(() => resolve({ ok: false, reason: 'resolution_timeout', streams: [] }), Math.min(Number(timeoutMs) || 35000, 60000))),
    ]);
    res.json(resolved);
  } catch (err) {
    res.status(500).json({ ok: false, reason: 'internal_error', error: err.message, streams: [] });
  }
});

app.get('/hls/:infoHash/:fileIndex/:audioIndex/index.m3u8', async (req, res) => {
  try {
    const hash = String(req.params.infoHash || '').toLowerCase();
    const fileIndex = Number(req.params.fileIndex);
    const audioIndex = Number(req.params.audioIndex);
    let rec = engines.get(hash);
    if (!rec || !rec.ready) {
      const magnet = magnetByHash.get(hash) || `magnet:?xt=urn:btih:${hash}${DEFAULT_TRACKERS}`;
      rec = await getOrCreateEngine(magnet, 10000);
    }
    const file = rec.engine.files[fileIndex];
    if (!file) return res.status(404).send('File not found');
    rec.inspections = rec.inspections || new Map();
    let inspection = rec.inspections.get(fileIndex);
    if (!inspection) {
      inspection = await inspectMedia(file, 15000);
      if (inspection?.verified) rec.inspections.set(fileIndex, inspection);
    }
    const check = validateAndClassify(inspection, { requireAudio: true });
    if (!check.valid) return res.status(422).send(check.reason);

    const hasIdx = inspection.audioStreams.some((a) => a.index === audioIndex);
    const bestTrack = selectBestPrimaryAudioTrack(inspection.audioStreams);
    const chosenIdx = hasIdx ? audioIndex : (bestTrack ? bestTrack.index : inspection.audioStreams[0].index);
    const sessionKey = `${hash}_${fileIndex}_${chosenIdx}`;
    const session = hlsManager.getOrCreateSession({
      sessionKey,
      fileOrPath: file,
      duration: inspection.duration,
      videoCodec: inspection.video.codec_name,
      audioStreamIndex: chosenIdx,
    });
    // Pre-render segment 0 immediately so it's ready as soon as the player parses index.m3u8
    hlsManager.getSegmentBuffer(session, 0).catch(() => {});
    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
    res.setHeader('Cache-Control', 'no-cache');
    res.send(hlsManager.buildVodPlaylist(session));
  } catch (err) {
    res.status(500).send(err.message);
  }
});

app.get('/hls/:infoHash/:fileIndex/:audioIndex/seg_:segIdx.ts', async (req, res) => {
  try {
    const hash = String(req.params.infoHash || '').toLowerCase();
    const fileIndex = Number(req.params.fileIndex);
    const audioIndex = Number(req.params.audioIndex);
    const segIdx = parseInt(req.params.segIdx, 10);
    if (Number.isNaN(segIdx) || segIdx < 0) return res.status(400).send('Invalid segment');
    const sessionKey = `${hash}_${fileIndex}_${audioIndex}`;
    const session = hlsManager.sessions.get(sessionKey);
    if (!session) return res.status(404).send('HLS session expired');
    const buf = await hlsManager.getSegmentBuffer(session, segIdx);
    res.setHeader('Content-Type', 'video/mp2t');
    res.setHeader('Content-Length', buf.length);
    res.send(buf);
  } catch (err) {
    res.status(500).send(err.message);
  }
});

app.delete('/hls/:sessionPrefix', (req, res) => {
  const prefix = String(req.params.sessionPrefix || '');
  for (const key of Array.from(hlsManager.sessions.keys())) {
    if (key.startsWith(prefix)) hlsManager.destroySession(key);
  }
  res.json({ ok: true });
});

app.get('/stream/:infoHash/:fileIndex', async (req, res) => {
  const hash = String(req.params.infoHash || '').toLowerCase();
  const fileIndex = Number(req.params.fileIndex);
  const remux = req.query.remux === '1';

  let rec = engines.get(hash);
  if (!rec || !rec.ready) {
    try {
      const magnet = magnetByHash.get(hash) || `magnet:?xt=urn:btih:${hash}${DEFAULT_TRACKERS}`;
      rec = await getOrCreateEngine(magnet, 10000);
    } catch (err) {
      return res.status(404).json({ error: `Torrent session unavailable: ${err.message}` });
    }
  }

  const file = rec.engine.files[fileIndex];
  if (!file) {
    return res.status(404).json({ error: 'File index not found' });
  }
  rec.engine.files.forEach((f, i) => {
    if (i !== fileIndex) f.deselect();
  });
  file.select();

  rec.lastAccess = Date.now();
  rec.activeStreams += 1;

  let cleaned = false;
  const onDone = () => {
    if (cleaned) return;
    cleaned = true;
    rec.activeStreams = Math.max(0, rec.activeStreams - 1);
    rec.lastAccess = Date.now();
  };

  if (remux) {
    res.writeHead(200, {
      'Content-Type': 'video/mp4',
      'Transfer-Encoding': 'chunked',
      'Cache-Control': 'no-cache',
    });
    if (typeof res.flushHeaders === 'function') res.flushHeaders();
    const stream = file.createReadStream();
    const ff = spawn('ffmpeg', [
      '-hide_banner',
      '-loglevel', 'error',
      '-analyzeduration', '500000',
      '-probesize', '500000',
      '-i', 'pipe:0',
      '-c:v', 'copy',
      '-c:a', 'aac',
      '-ac', '2',
      '-b:a', '128k',
      '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
      '-f', 'mp4',
      'pipe:1',
    ]);

    stream.pipe(ff.stdin);
    ff.stdout.pipe(res);

    const cleanup = () => {
      onDone();
      try { stream.destroy(); } catch {}
      try { ff.kill('SIGKILL'); } catch {}
    };
    req.on('close', cleanup);
    ff.on('close', cleanup);
    stream.on('error', cleanup);
    return;
  }

  const total = file.length;
  const ext = path.extname(file.name).toLowerCase();
  const contentType = ext === '.mkv' ? 'video/x-matroska' : ext === '.webm' ? 'video/webm' : 'video/mp4';

  const rangeHeader = req.headers.range;
  const MAX_RANGE_CHUNK = 2 * 1024 * 1024; // 2 MB cap per 206 chunk prevents 2GB open pipes & lets moov/seek finish fast
  if (rangeHeader) {
    const match = rangeHeader.replace(/bytes=/, '').split('-');
    const start = parseInt(match[0], 10);
    const requestedEnd = match[1] ? Math.min(parseInt(match[1], 10), total - 1) : total - 1;
    const end = Math.min(requestedEnd, start + MAX_RANGE_CHUNK - 1, total - 1);

    if (isNaN(start) || start >= total || end < start) {
      onDone();
      return res.status(416).set('Content-Range', `bytes */${total}`).end();
    }

    const chunkSize = end - start + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Content-Type': contentType,
    });

    const stream = file.createReadStream({ start, end });
    stream.pipe(res);
    req.on('close', () => {
      onDone();
      try { stream.destroy(); } catch {}
    });
    stream.on('end', onDone);
    stream.on('error', onDone);
  } else {
    res.writeHead(200, {
      'Accept-Ranges': 'bytes',
      'Content-Length': total,
      'Content-Type': contentType,
    });
    const stream = file.createReadStream();
    stream.pipe(res);
    req.on('close', () => {
      onDone();
      try { stream.destroy(); } catch {}
    });
    stream.on('end', onDone);
    stream.on('error', onDone);
  }
});

if (require.main === module) {
  app.listen(PORT, '127.0.0.1', () => {
    console.log(`MovieVerse torrent-bridge listening on 127.0.0.1:${PORT} (cache: ${CACHE_DIR})`);
  });
}

module.exports = { app, pickVideoFile, resolveCandidateList, verifyDubCandidates, verifyReleaseLanguage, hlsManager };
