import { CONFIG } from '../config';

export const BASE = CONFIG.APP_URL.replace(/\/$/, '');

export interface MovieCard {
  subject_id: string;
  title: string;
  cover: string;
  rating?: string | number;
  imdb_rating?: string | number;
  type?: string;
  year?: string | number;
  genre?: string;
  quality?: string;
}

export interface Feed {
  trending: MovieCard[];
  cinema: MovieCard[];
  hollywood: MovieCard[];
  bollywood: MovieCard[];
  south_indian?: MovieCard[];
  series?: MovieCard[];
  anime?: MovieCard[];
  asian_drama?: MovieCard[];
  pakistani_dramas?: MovieCard[];
  indian_dramas?: MovieCard[];
  kdrama?: MovieCard[];
  top_rated?: MovieCard[];
  new_releases?: MovieCard[];
  action?: MovieCard[];
  scifi?: MovieCard[];
  comedy?: MovieCard[];
  horror?: MovieCard[];
  anime_series?: MovieCard[];
  anime_movies?: MovieCard[];
  anime_classic?: MovieCard[];
  cartoons?: MovieCard[];
}

export interface StreamSource {
  url: string;
  quality: string;
  format: string;
  size_mb?: number;
  codec?: string;
  headers?: Record<string, string>;
  source?: string;
  quality_value?: number;
  resolution_tag?: string;
}

export interface DetailData {
  subject_id: string;
  title: string;
  description: string;
  cover: string;
  backdrop?: string;
  type?: string;
  genre?: string;
  release_date?: string;
  imdb_rating?: string | number;
  rating?: string | number;
  cast?: string;
  director?: string;
  duration?: string;
  coming_soon?: boolean;
  dubs?: { subject_id: string; lang_name: string }[];
  detail_path?: string;
  seasons?: any[];
}

export interface FallbackServer {
  id: string;
  name: string;
  url: string;
  type?: string;
}

export interface StreamData {
  title?: string;
  streams: StreamSource[];
  fallback_servers?: FallbackServer[];
  dubs?: { subject_id: string; lang_name: string }[];
  detail_path?: string;
}

export interface SearchResult {
  subject_id: string;
  title: string;
  cover: string;
  type?: string;
  year?: string | number;
  imdb_rating?: string | number;
  rating?: string | number;
  genre?: string;
}

const get = async <T>(path: string, retries = 3, timeoutMs = 15000): Promise<T> => {
  let lastErr: any;
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      const res = await fetch(`${BASE}${path}`, {
        headers: { 'Accept': 'application/json' },
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json() as Promise<T>;
    } catch (err: any) {
      lastErr = err;
      // Don't retry on 4xx client errors — only network/timeout/5xx
      if (err?.message?.startsWith('HTTP 4')) throw err;
      if (attempt < retries - 1) {
        await new Promise(r => setTimeout(r, 400 * Math.pow(2, attempt))); // 400ms, 800ms
      }
    }
  }
  throw lastErr;
};

let _inflightFeedPromise: Promise<Feed> | null = null;

export const api = {
  feed: () => {
    if (_inflightFeedPromise) return _inflightFeedPromise;
    _inflightFeedPromise = get<Feed>('/api/feed').finally(() => {
      _inflightFeedPromise = null;
    });
    return _inflightFeedPromise;
  },

  prefetchFeed: () => {
    api.feed().catch(() => { });
  },

  search: (query: string) =>
    get<{ results: SearchResult[] }>(`/search?q=${encodeURIComponent(query)}`),

  detail: (id: string) => get<DetailData>(`/detail/${id}`),

  streams: (id: string, season = 0, ep = 0, detailPath?: string, bust = false) =>
    get<StreamData>(
      `/api/stream/${id}?se=${season}&ep=${ep}${detailPath ? `&detail_path=${encodeURIComponent(detailPath)}` : ''}${bust ? `&_bust=${Date.now()}` : ''}`,
      2,
      75000
    ),

  episodes: (id: string) =>
    get<{ subject_id: string; seasons: any[] }>(`/episodes/${id}`),

  captions: (id: string, season = 0, ep = 0) =>
    get<{ captions: Array<{ id: string; language: string; url: string; code?: string }> }>(
      `/api/stream/${id}/captions?se=${season}&ep=${ep}`
    ),

  onlineSubtitles: (title: string, year?: string, season = 0, ep = 0) =>
    get<{ count: number; subtitles: Array<{ id: string; language: string; proxy_url: string; filename?: string }> }>(
      `/api/subtitles/online?title=${encodeURIComponent(title)}${year ? `&year=${year}` : ''}&se=${season}&ep=${ep}`
    ),

  proxyUrl: (streamUrl: string, referer?: string) => {
    if (streamUrl.includes('/api/torrent/') || streamUrl.startsWith(BASE + '/api/')) {
      return streamUrl;
    }
    const ref = (!referer || referer.includes('aoneroom.com')) ? 'https://movie-box.co/' : referer;
    return `${BASE}/api/proxy/stream?url=${encodeURIComponent(streamUrl)}&referer=${encodeURIComponent(ref)}`;
  },

  proxyCaptionUrl: (captionUrl: string) => {
    if (captionUrl.startsWith('http://') || captionUrl.startsWith('https://')) {
      return `${BASE}/api/proxy/caption?url=${encodeURIComponent(captionUrl)}`;
    }
    return `${BASE}${captionUrl}`;
  },

  resolvePoster: (url?: string) => resolvePoster(url),
};

export function resolvePoster(url?: string): string {
  if (!url || typeof url !== 'string' || !url.trim()) {
    return 'https://images.unsplash.com/photo-1489599849927-2ee91cede3ba?w=400&q=80';
  }

  let clean = url.trim();

  // Unwrap any nested /api/image?url= or /api/proxy/image?url= chain
  // so we always get back the raw canonical image URL before rewrapping.
  for (let i = 0; i < 5; i++) {
    const proxyPrefixes = [
      `${BASE}/api/image?url=`,
      `${BASE}/api/proxy/image?url=`,
      '/api/image?url=',
      '/api/proxy/image?url=',
    ];
    let unwrapped = false;
    for (const prefix of proxyPrefixes) {
      if (clean.startsWith(prefix)) {
        try {
          const inner = clean.slice(prefix.length);
          // inner may contain extra query params after the url value — isolate url portion
          const rawUrl = decodeURIComponent(inner.split('&')[0]);
          clean = rawUrl;
          unwrapped = true;
          break;
        } catch {
          // malformed – stop unwrapping
          break;
        }
      }
    }
    if (!unwrapped) break;
  }

  // Now route the clean raw URL appropriately
  if (clean.startsWith('/api/image') || clean.startsWith('/api/proxy/image')) {
    // Leftover relative proxy path — just prefix BASE (should be rare after unwrap)
    return `${BASE}${clean}`;
  }
  if (clean.includes('pbcdn.aoneroom.com') || clean.includes('pbcdnw.aoneroom.com') || clean.includes('aoneroom.com')) {
    return `${BASE}/api/image?url=${encodeURIComponent(clean)}`;
  }
  return clean;
}

export async function submitUserRequest(payload: {
  kind: 'request' | 'broken_stream';
  title: string;
  media_type?: string;
  season?: number;
  episode?: number;
  subject_id?: string;
  server?: string;
  notes?: string;
  platform?: string;
}): Promise<{ status: string; id?: string; message?: string }> {
  const res = await fetch(`${BASE}/api/requests/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ platform: 'android', ...payload }),
  });
  return res.json();
}

export interface SportChannel {
  id: string;
  name: string;
  group: string;
  sport?: string;
  status?: 'live' | 'upcoming' | 'channel';
  team1?: string;
  team2?: string;
  logo1?: string;
  logo2?: string;
  league?: string;
  league_logo?: string;
  match_time?: string;
  poster?: string;
  stream_url: string;
}

export async function getSportsChannels(): Promise<{ available: boolean; channels: SportChannel[]; categories: string[] }> {
  const res = await fetch(`${BASE}/api/sports/channels`);
  return res.json();
}

export async function resolveSportStreams(channelId: string): Promise<{ streams: any[] }> {
  const cleanId = channelId.replace(/^sport_/, '');
  const res = await fetch(`${BASE}/api/sports/resolve/${encodeURIComponent(cleanId)}`);
  return res.json();
}

