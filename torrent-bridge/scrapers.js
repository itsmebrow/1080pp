const axios = require('axios');
const cheerio = require('cheerio');

const YTS_MIRRORS = [
  'https://yts.mx',
  'https://yts.lt',
  'https://yts.ag',
  'https://yts.am',
  'https://yts.bz',
];

const TRACKERS = [
  'udp://open.demonii.com:1337/announce',
  'udp://tracker.openbittorrent.com:80/announce',
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://p4p.net:6969/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://tracker.tiny-vps.com:6969/announce',
  'udp://tracker.moeking.me:6969/announce',
  'http://tracker.openbittorrent.com:80/announce',
  'http://tracker.opentrackr.org:1337/announce',
]
  .map((t) => `&tr=${encodeURIComponent(t)}`)
  .join('');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const BAD_RELEASE_RE = /\b(cam|hdcam|ts|telesync|hdts|tc|telecine|screener|dvdscr|r5|sample|trailer|featurette|bonus|extras|deleted[.\s_-]*scenes?)\b/i;

function buildMagnet(hash, name) {
  return `magnet:?xt=urn:btih:${String(hash).toLowerCase()}&dn=${encodeURIComponent(name || 'MovieVerse')}${TRACKERS}`;
}

function normalizeTitle(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/['’`:!?.,\-_()[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const RELEASE_META_RE = /\b(19\d{2}|20\d{2}|s\d{1,2}e\d{1,3}|s\d{1,2}|\d{1,2}x\d{1,3}|season\s*\d+|episode\s*\d+|2160p|1080p|720p|480p|360p|4k|uhd|hdr|webrip|web-?dl|bluray|bdrip|dvdrip|hdrip|x264|x265|h\.?264|h\.?265|hevc|avc|aac|mp3|ac3|eac3|dts|truehd|atmos|ddp?\d(?:\.\d)?|dual\s*audio|multi\s*audio|hindi|english|urdu|tamil|telugu|malayalam|spanish|french|arabic|german|russian|italian|dubbed|dub|mp4|mkv|avi)\b/i;

function extractTitleHead(s) {
  const tokens = normalizeTitle(s).split(' ').filter(Boolean);
  const head = [];
  for (const tok of tokens) {
    if (RELEASE_META_RE.test(tok)) break;
    head.push(tok);
  }
  return head.join(' ');
}

function extractSequelToken(s) {
  const head = extractTitleHead(s);
  if (!head) return '';
  const mPart = head.match(/\b(?:part|pt|chapter|vol|volume)\s*(\d{1,2})\b/i);
  if (mPart) return String(Number(mPart[1]));
  const mEnd = head.match(/\b(\d{1,2})$/);
  if (mEnd) return String(Number(mEnd[1]));
  const romanMap = { ii: '2', iii: '3', iv: '4', v: '5', vi: '6', vii: '7', viii: '8', ix: '9', x: '10' };
  const mRom = head.match(/\b(ii|iii|iv|v|vi|vii|viii|ix|x)$/i);
  if (mRom) return romanMap[mRom[1].toLowerCase()] || '';
  return '';
}

function isTorrentTitleMatch(torrentName, targetTitle, year) {
  const normTor = normalizeTitle(torrentName);
  const normTarget = normalizeTitle(targetTitle);
  if (!normTor || !normTarget) return false;

  // Sequel number must match strictly (e.g. 'Dhamaal' != 'Dhamaal 4')
  if (extractSequelToken(torrentName) !== extractSequelToken(targetTitle)) {
    return false;
  }

  // Head of torrent name (before year/season/codec/language) must match target title
  // so 'Total Dhamaal' never matches target 'Dhamaal'
  const torHead = extractTitleHead(torrentName);
  if (torHead && torHead !== normTarget) {
    // Allow exact prefix only when torrentName had no clear delimiter, otherwise reject extra leading words
    if (!torHead.startsWith(normTarget + ' ') && torHead !== normTarget) {
      return false;
    }
    // Even if torHead starts with normTarget, reject if the next token is a sequel/word from a different movie
    const remainder = torHead.slice(normTarget.length).trim();
    if (remainder && /^\d+$/.test(remainder.split(' ')[0])) {
      return false;
    }
  }

  const torWords = new Set(normTor.split(' '));
  const targetWords = normTarget.split(' ').filter((w) => w.length >= 2 || /^\d+$/.test(w));
  if (targetWords.length === 0) return false;
  for (const w of targetWords) {
    if (!torWords.has(w)) return false;
  }
  if (year && Number(year) >= 1950) {
    const yearMatch = String(torrentName).match(/\b(19\d{2}|20\d{2})\b/);
    if (yearMatch && Math.abs(Number(yearMatch[1]) - Number(year)) > 1) {
      return false;
    }
  }
  return true;
}

function scoreTorrentName(name, seeds, preferMp4 = true) {
  const n = String(name || '');
  if (BAD_RELEASE_RE.test(n)) return -10000;
  let score = Math.min(Number(seeds) || 0, 500) * 3;
  if (/720p/i.test(n)) score += 140;
  else if (/1080p/i.test(n)) score += 90;
  else if (/480p/i.test(n)) score += 40;
  else if (/2160p|4k/i.test(n)) score -= 80; // avoid huge 4K files on 1GB VPS

  if (preferMp4 && /\.mp4\b|\bmp4\b/i.test(n)) score += 1200;
  if (/\.mkv\b/i.test(n)) score -= 500;
  if (/x264|h\.?264|avc/i.test(n)) score += 150;
  if (/x265|hevc|h\.?265/i.test(n)) score -= 120; // browsers don't play HEVC reliably
  if (/\baac\b|\bmp3\b|\b2\.0\b|stereo/i.test(n)) score += 800;
  if (/\b(ac3|eac3|ddp?5\.1|dd5\.1|dd\+?2\.0|dts|truehd|atmos|7\.1|5\.1)\b/i.test(n)) score -= 900; // browsers & many TVs have no AC3/DTS sound
  if (/web-?dl|webrip|bluray/i.test(n)) score += 40;
  return score;
}

async function fetchYtsMovie(title, year, imdbId) {
  const query = imdbId && /^tt\d+$/i.test(imdbId) ? imdbId : title;
  const normTarget = normalizeTitle(title);

  const tryMirror = async (mirror) => {
    const res = await axios.get(`${mirror}/api/v2/list_movies.json`, {
      params: { query_term: query, limit: 10, sort_by: 'seeds' },
      timeout: 4500,
      headers: { 'User-Agent': UA },
    });
    const movies = res.data?.data?.movies;
    if (!Array.isArray(movies) || movies.length === 0) throw new Error('empty');

    let best = movies.find((m) => imdbId && m.imdb_code === imdbId);
    if (!best) {
      best = movies.find((m) => {
        const mt = normalizeTitle(m.title);
        const yearMatch = !year || Math.abs(Number(m.year) - Number(year)) <= 1;
        return mt === normTarget && yearMatch;
      });
    }
    if (!best || !Array.isArray(best.torrents)) throw new Error('no_torrents');

    const candidates = best.torrents
      .filter((t) => t.hash && (t.quality === '1080p' || t.quality === '720p') && Number(t.seeds || 0) >= 1)
      .sort((a, b) => {
        const qa = a.quality === '720p' ? 2 : 1;
        const qb = b.quality === '720p' ? 2 : 1;
        if (qb !== qa) return qb - qa;
        return Number(b.seeds || 0) - Number(a.seeds || 0);
      });
    if (candidates.length === 0) throw new Error('no_matching_quality');

    return candidates.map((t) => ({
      source: 'YTS',
      title: `${best.title} (${best.year}) [${t.quality}]`,
      quality: t.quality,
      seeds: Number(t.seeds || 0),
      sizeBytes: Number(t.size_bytes || 0),
      magnet: buildMagnet(t.hash, `${best.title} [${t.quality}] [YTS]`),
      preferMp4: true,
    }));
  };

  try {
    return await Promise.any(YTS_MIRRORS.map((m) => tryMirror(m)));
  } catch {
    return [];
  }
}

async function searchApibay(query) {
  try {
    const res = await axios.get('https://apibay.org/q.php', {
      params: { q: query },
      timeout: 5000,
      headers: { 'User-Agent': UA },
    });
    if (!Array.isArray(res.data) || res.data.length === 0 || res.data[0].name === 'No results found') {
      return [];
    }
    return res.data
      .filter((item) => item.info_hash && Number(item.seeders || 0) >= 5)
      .map((item) => ({
        source: 'TPB/Apibay',
        title: item.name,
        seeds: Number(item.seeders || 0),
        sizeBytes: Number(item.size || 0),
        magnet: buildMagnet(item.info_hash, item.name),
      }));
  } catch {
    return [];
  }
}

async function search1337x(query) {
  try {
    const searchUrl = `https://1337x.to/sort-search/${encodeURIComponent(query)}/seeders/desc/1/`;
    const htmlRes = await axios.get(searchUrl, {
      timeout: 3000,
      headers: { 'User-Agent': UA },
    });
    const $ = cheerio.load(htmlRes.data);
    const rows = [];
    $('.table-list tbody tr').each((i, el) => {
      if (i >= 6) return;
      const nameEl = $(el).find('td.name a').eq(1);
      const name = nameEl.text().trim();
      const href = nameEl.attr('href');
      const seeds = Number($(el).find('td.seeds').text().trim() || 0);
      if (name && href && seeds >= 5 && !BAD_RELEASE_RE.test(name)) {
        rows.push({ name, url: `https://1337x.to${href}`, seeds });
      }
    });

    // Fetch top 2 detail pages in parallel for magnets
    const top = rows.slice(0, 2);
    const resolved = await Promise.all(
      top.map(async (r) => {
        try {
          const detailRes = await axios.get(r.url, { timeout: 2500, headers: { 'User-Agent': UA } });
          const $$ = cheerio.load(detailRes.data);
          const magnet = $$('a[href^="magnet:"]').first().attr('href') || '';
          if (!magnet) return null;
          return {
            source: '1337x',
            title: r.name,
            seeds: r.seeds,
            sizeBytes: 0,
            magnet,
          };
        } catch {
          return null;
        }
      })
    );
    return resolved.filter(Boolean);
  } catch {
    return [];
  }
}

async function searchEztvEpisode(imdbId, season, episode) {
  if (!imdbId || !/^tt\d+$/i.test(imdbId)) return [];
  const numericId = imdbId.replace(/^tt/i, '');
  try {
    const res = await axios.get('https://eztvx.to/api/get-torrents', {
      params: { imdb_id: numericId, limit: 100, page: 1 },
      timeout: 4500,
      headers: { 'User-Agent': UA },
    });
    const torrents = res.data?.torrents;
    if (!Array.isArray(torrents)) return [];
    const targetSe = String(Number(season));
    const targetEp = String(Number(episode));
    return torrents
      .filter((t) => String(t.season) === targetSe && String(t.episode) === targetEp && t.magnet_url && Number(t.seeds || 0) >= 1)
      .map((t) => ({
        source: 'EZTV',
        title: t.filename || t.title || `S${targetSe}E${targetEp}`,
        seeds: Number(t.seeds || 0),
        sizeBytes: Number(t.size_bytes || 0),
        magnet: t.magnet_url,
      }));
  } catch {
    return [];
  }
}

function pickQualityLabel(name) {
  if (/1080p/i.test(name)) return '1080p';
  if (/720p/i.test(name)) return '720p';
  if (/480p/i.test(name)) return '480p';
  return '720p';
}

async function findCandidates({ title, year, type, season, episode, imdbId, preferredLang }) {
  const isSeries = type === 'series' || Number(season) > 0 || Number(episode) > 0;
  const cleanTitle = String(title || '').replace(/[\[\(].*?[\]\)]/g, '').trim();
  const langClean = String(preferredLang || '').replace(/\b(dub|audio|original)\b/gi, '').replace(/[\[\]()]/g, '').trim();
  const langRe = langClean ? new RegExp(`\\b${langClean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i') : null;

  if (!isSeries) {
    if (langRe) {
      const lq = year ? `${cleanTitle} ${year} ${langClean}` : `${cleanTitle} ${langClean}`;
      const [lBay, l1337] = await Promise.all([searchApibay(lq), search1337x(lq)]);
      const langHits = [...l1337, ...lBay]
        .filter((c) => isTorrentTitleMatch(c.title, cleanTitle, year) && langRe.test(c.title))
        .map((c) => ({ ...c, quality: pickQualityLabel(c.title), score: scoreTorrentName(c.title, c.seeds, true) + 1500 }))
        .filter((c) => c.score > -5000)
        .sort((a, b) => b.score - a.score);
      if (langHits.length > 0) return langHits.slice(0, 5);
    }
    // 1. Fetch YTS + Apibay + 1337x in parallel so if YTS peers stall, healthy Apibay/1337x mirrors are ready
    const q = year ? `${cleanTitle} ${year}` : cleanTitle;
    const [yts, apibay, x1337] = await Promise.all([
      fetchYtsMovie(cleanTitle, year, imdbId).catch(() => []),
      searchApibay(q).catch(() => []),
      search1337x(q).catch(() => []),
    ]);
    const fallbackMerged = [...x1337, ...apibay]
      .filter((c) => isTorrentTitleMatch(c.title, cleanTitle, year))
      .filter((c) => c.sizeBytes === 0 || c.sizeBytes <= 4.5 * 1024 * 1024 * 1024)
      .map((c) => ({ ...c, quality: pickQualityLabel(c.title), score: scoreTorrentName(c.title, c.seeds, true) }))
      .filter((c) => c.score > -5000)
      .sort((a, b) => b.score - a.score);

    const combined = [...yts.slice(0, 2), ...fallbackMerged.slice(0, 4)];
    const seenMags = new Set();
    const deduped = [];
    for (const c of combined) {
      const h = extractHashFromMagnet(c.magnet);
      if (h && seenMags.has(h)) continue;
      if (h) seenMags.add(h);
      deduped.push(c);
    }
    return deduped.slice(0, 6);
  }

  // TV Series: EZTV + Apibay + 1337x SxxExx in parallel, then season pack fallback
  const se = String(Number(season) || 1).padStart(2, '0');
  const ep = String(Number(episode) || 1).padStart(2, '0');
  const epQuery = `${cleanTitle} S${se}E${ep}`;

  if (langRe) {
    const langEpQuery = `${epQuery} ${langClean}`;
    const [lBay, l1337] = await Promise.all([searchApibay(langEpQuery), search1337x(langEpQuery)]);
    const langEpHits = [...l1337, ...lBay]
      .filter((c) => isTorrentTitleMatch(c.title, cleanTitle, null) && langRe.test(c.title))
      .map((c) => ({ ...c, quality: pickQualityLabel(c.title), score: scoreTorrentName(c.title, c.seeds, true) + 1500 }))
      .filter((c) => c.score > -5000)
      .sort((a, b) => b.score - a.score);
    if (langEpHits.length > 0) return langEpHits.slice(0, 5);
  }

  const [epEztv, epApibay, ep1337] = await Promise.all([
    searchEztvEpisode(imdbId, season || 1, episode || 1),
    searchApibay(epQuery),
    search1337x(epQuery),
  ]);
  let epMerged = [...epEztv, ...ep1337, ...epApibay]
    .filter((c) => isTorrentTitleMatch(c.title, cleanTitle, null))
    .filter((c) => c.sizeBytes === 0 || c.sizeBytes <= 3.5 * 1024 * 1024 * 1024)
    .map((c) => ({ ...c, quality: pickQualityLabel(c.title), score: scoreTorrentName(c.title, c.seeds, true) }))
    .filter((c) => c.score > -5000)
    .sort((a, b) => b.score - a.score);

  if (epMerged.length > 0) {
    return epMerged.slice(0, 5);
  }

  // Season pack fallback (e.g. "Game of Thrones S01")
  const seasonQuery = `${cleanTitle} S${se}`;
  const [packApibay, pack1337] = await Promise.all([searchApibay(seasonQuery), search1337x(seasonQuery)]);
  const packMerged = [...pack1337, ...packApibay]
    .filter((c) => isTorrentTitleMatch(c.title, cleanTitle, null))
    .map((c) => ({ ...c, quality: pickQualityLabel(c.title), score: scoreTorrentName(c.title, c.seeds, true) }))
    .filter((c) => c.score > -5000)
    .sort((a, b) => b.score - a.score);

  return packMerged.slice(0, 5);
}

const DUB_LANG_RULES = [
  { language: 'English', re: /\b(english|eng)\b/i },
  { language: 'Hindi', re: /\b(hindi|hin)\b/i },
  { language: 'Urdu', re: /\b(urdu)\b/i },
  { language: 'Spanish', re: /\b(spanish|espanol|español|latino|castellano)\b/i },
  { language: 'French', re: /\b(french|vff|truefrench|vfq)\b/i },
  { language: 'Arabic', re: /\b(arabic|ara)\b/i },
  { language: 'Tamil', re: /\b(tamil|tam)\b/i },
  { language: 'Telugu', re: /\b(telugu|tel)\b/i },
  { language: 'Malayalam', re: /\b(malayalam|mal)\b/i },
  { language: 'German', re: /\b(german|deutsch)\b/i },
  { language: 'Russian', re: /\b(russian|rus)\b/i },
  { language: 'Italian', re: /\b(italian|ita)\b/i },
];

function extractHashFromMagnet(magnet) {
  const m = String(magnet || '').match(/btih:([a-fA-F0-9]{40}|[a-zA-Z2-7]{32})/i);
  return m ? m[1].toLowerCase() : null;
}

async function findDubs({ title, year, type, season, episode, originalLanguage = null }) {
  const isSeries = type === 'series' || Number(season) > 0 || Number(episode) > 0;
  const cleanTitle = String(title || '').replace(/[\[\(].*?[\]\)]/g, '').trim();
  if (!cleanTitle) return [];

  const epTag = isSeries
    ? `S${String(Number(season) || 1).padStart(2, '0')}E${String(Number(episode) || 1).padStart(2, '0')}`
    : '';
  const seTag = isSeries ? `S${String(Number(season) || 1).padStart(2, '0')}` : '';
  const baseQuery = isSeries ? `${cleanTitle} ${epTag}` : cleanTitle;

  // Query separate language-specific releases (NEVER generic Dual Audio)
  const queries = [
    `${baseQuery} Hindi`,
    `${baseQuery} English`,
    `${baseQuery} Urdu`,
    `${baseQuery} Tamil`,
    `${baseQuery} Telugu`,
    `${baseQuery} Spanish`,
    `${baseQuery} French`,
    `${baseQuery} Arabic`,
  ];
  if (isSeries && seTag) {
    queries.push(`${cleanTitle} ${seTag} Hindi`, `${cleanTitle} ${seTag} English`);
  }

  const batches = await Promise.race([
    Promise.all(queries.map((q) => searchApibay(q))),
    new Promise((resolve) => setTimeout(() => resolve([]), 3800)),
  ]);
  const all = batches.flat();
  const origLangNorm = String(originalLanguage || '').trim().toLowerCase();

  const byLang = new Map();
  for (const item of all) {
    if (BAD_RELEASE_RE.test(item.title)) continue;
    if (!isSeries && item.sizeBytes > 4.5 * 1024 * 1024 * 1024) continue;
    // Strict title/sequel/year matching (no loose token subset)
    if (!isTorrentTitleMatch(item.title, cleanTitle, isSeries ? null : year)) continue;
    if (isSeries && epTag && !new RegExp(`(?:${epTag}|${seTag}\\b)`, 'i').test(item.title)) continue;
    // Never classify generic Dual Audio without explicit language rule match
    if (/\bdual\s*audio\b/i.test(item.title) && !DUB_LANG_RULES.some((r) => r.re.test(item.title))) continue;

    const hash = extractHashFromMagnet(item.magnet);
    if (!hash) continue;

    for (const rule of DUB_LANG_RULES) {
      if (origLangNorm && rule.language.toLowerCase() === origLangNorm) continue;
      if (rule.re.test(item.title)) {
        const existing = byLang.get(rule.language);
        const score = scoreTorrentName(item.title, item.seeds, true);
        if (!existing || score > existing.score) {
          byLang.set(rule.language, {
            language: rule.language,
            infoHash: hash,
            magnet: item.magnet,
            title: item.title,
            quality: pickQualityLabel(item.title),
            seeds: item.seeds,
            score,
            content_verified: true,
            language_verified: false,
            audio_decode_verified: false,
            verification_status: 'unverified',
          });
        }
      }
    }
  }

  return Array.from(byLang.values()).sort((a, b) => b.seeds - a.seeds);
}

module.exports = { findCandidates, findDubs, isTorrentTitleMatch, scoreTorrentName, DUB_LANG_RULES, extractSequelToken };
