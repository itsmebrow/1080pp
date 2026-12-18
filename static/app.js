/**
 * MovieVerse Cinema — v3.0 Client Logic
 * Modern, adaptive cinema streaming with multi-audio dubs and 1080p player
 */

// ─── STATE ─────────────────────────────────────────────────────────────────
let currentTab = 'home';
let moviesPage = 1;
let moviesSort = 'RECOMMEND';
let currentMovieCategory = 'all';
let moviesGenreFilter = 'ALL';
let seriesPage = 1;
let seriesSort = 'RECOMMEND';
let currentSeriesCategory = 'all';

let activeStreamList = [];
let activeCaptionList = [];
let currentSelectedCaption = '';
let activeDubsList = [];
let currentTitleDubs = [];  // Persistent dubs for currently loaded title
let activeFallbackServers = [];
let currentSelectedServer = 'direct';
let activeMediaMeta = null;
let currentPlayingStream = null;
let currentPlayingSubjectId = '';
let activeOriginalSubjectId = '';  // Subject ID of the true original language entry
let currentSeason = 0;
let currentEpisode = 0;
let currentPlaybackMode = 'proxy';
let activeDetailItem = null;

let nextEpTimer = null;
let nextEpSecondsLeft = 5;

let plyrInstance = null;
let hlsInstance = null;

// ─── CLIENT-SIDE DETAIL CACHE (10-min TTL, eliminates redundant /detail/ fetches) ─
const _detailCache = new Map(); // key: subjectId → {data, expiry}
function _getCachedDetail(sid) {
    const entry = _detailCache.get(String(sid));
    if (entry && Date.now() < entry.expiry) return entry.data;
    return null;
}
function _setCachedDetail(sid, data) {
    _detailCache.set(String(sid), { data, expiry: Date.now() + 10 * 60 * 1000 });
}
async function _fetchDetail(sid, opts = {}) {
    const cached = _getCachedDetail(sid);
    if (cached) return cached;
    const res = await fetch(`/detail/${sid}`, opts);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const d = await res.json();
    if (d && d.title) _setCachedDetail(sid, d);
    return d;
}

function safeText(id, text) {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
}

function safeAttr(id, attr, val) {
    const el = document.getElementById(id);
    if (el) el[attr] = val;
}

// ─── HERO CAROUSEL DATA (Verified 2026 / 1080p Cinema with HD Posters) ──────
const HERO_SLIDES = [
    {
        title: 'Sacrifice [Hindi]',
        subject_id: '5244918809701544168',
        rating: '7.5',
        year: '2026',
        genre: 'Action • Thriller • Crime',
        desc: 'A gripping race against time where past choices collide with life-or-death decisions. Multi-language dubs available in Hindi, Tamil, Telugu, and Original Audio.',
        backdrop: 'https://images.unsplash.com/photo-1534447677768-be436bb09401?w=1920&q=80&fit=crop',
        cover: 'https://pbcdn.aoneroom.com/image/2026/10/18/c256143681ae74820d09386ea5c6372f.jpg',
        type: 'Movie'
    },
    {
        title: 'Masterplan [Hindi]',
        subject_id: '5774857026010610896',
        rating: '7.0',
        year: '2026',
        genre: 'Action • Drama • Suspense',
        desc: 'A mastermind pulls off an intricate heist that turns the tables on both the authorities and the syndicate. Stream in 1080p Ultra HD.',
        backdrop: 'https://images.unsplash.com/photo-1509347528160-9a9e33742cdb?w=1920&q=80&fit=crop',
        cover: 'https://pbcdnw.aoneroom.com/image/2026/10/12/f2a6e0c0317e0b5774ff05178652d3a3.jpg',
        type: 'Movie'
    },
    {
        title: 'Prahaar: The Untold Story',
        subject_id: '2652252799219691752',
        rating: '6.8',
        year: '2026',
        genre: 'Biography • Drama • Courtroom',
        desc: 'The courtroom saga chronicling the relentless pursuit of justice by legendary special public prosecutor Ujjwal Nikam.',
        backdrop: 'https://images.unsplash.com/photo-1451187580459-43490279c0fa?w=1920&q=80&fit=crop',
        cover: 'https://pbcdn.aoneroom.com/image/2026/10/12/74cf309e3ba0cbfbc247fc23fc7b4697.jpg',
        type: 'Movie'
    },
    {
        title: 'Inception',
        subject_id: '6391474290696802080',
        rating: '8.8',
        year: '2010',
        genre: 'Sci-Fi • Action • Thriller',
        desc: 'A thief who steals corporate secrets through dream-sharing technology is given the inverse task of planting an idea into the mind of a C.E.O.',
        backdrop: 'https://images.unsplash.com/photo-1446776877081-d282a0f896e2?w=1920&q=80&fit=crop',
        cover: 'https://m.media-amazon.com/images/M/MV5BMjAxMzY3NjcxNF5BMl5BanBnXkFtZTcwNTI5OTM0Mw@@._V1_SX500.jpg',
        type: 'Movie'
    }
];

let currentHeroIndex = 0;
let heroCarouselTimer = null;

// ─── API ENDPOINTS DOCS ─────────────────────────────────────────────────────
const API_ENDPOINTS = [
    { method: 'GET', path: '/api/feed/home-curated', desc: 'Curated fresh shelves (Trending, Cinema, Hollywood, Series)', example: '/api/feed/home-curated' },
    { method: 'GET', path: '/api/stream/{id}', desc: 'Extract 1080p/720p/480p signed MP4 & DASH streams', example: '/api/stream/5244918809701544168' },
    { method: 'GET', path: '/api/stream/{id}/captions', desc: 'Multi-language SRT subtitle URLs', example: '/api/stream/5244918809701544168/captions' },
    { method: 'GET', path: '/detail/{id}', desc: 'Metadata, synopsis, genres, dubs breakdown', example: '/detail/5244918809701544168' },
    { method: 'GET', path: '/episodes/{id}', desc: 'TV Series season & episode breakdowns', example: '/episodes/6207982430134357800' },
    { method: 'GET', path: '/search?q={query}&page=1', desc: 'Keyword search with ratings & posters', example: '/search?q=Inception' },
    { method: 'GET', path: '/search/suggest?q={query}', desc: 'Live debounced autocomplete suggestions', example: '/search/suggest?q=Avatar' },
    { method: 'GET', path: '/movies?page=1&per_page=24&category=all', desc: 'Filtered movie catalog (categorized by Hollywood/Bollywood/Cinema)', example: '/movies?page=1&per_page=6&category=hollywood' },
    { method: 'GET', path: '/tv-series?page=1&per_page=24', desc: 'Paginated TV series catalog', example: '/tv-series?page=1&per_page=6' },
    { method: 'GET', path: '/api/proxy/stream?url={signed_url}', desc: 'HTTP Range proxy with anti-hotlink bypass', example: '/api/proxy/stream' },
    { method: 'GET', path: '/api/proxy/caption?url={srt_url}', desc: 'SRT → WebVTT subtitle converter proxy', example: '/api/proxy/caption' }
];

// ─── 💰 AD MONETIZATION ENGINE (Monetag + Adsterra + Frequency Capping) ────────
// Ads are optimized to:
// 1. Never block stream loading — movie buffers in parallel during the preroll
// 2. Frequency-capped to max once every 15 minutes (localStorage)
// 3. Always skippable after 5 seconds — user is never trapped
const AdEngine = {
    // ── Config ──────────────────────────────────────────────────────────────
    AD_COOLDOWN_MS: 3 * 60 * 1000,     // 3 minutes between ads
    PREROLL_DURATION: 4,               // seconds before skip enabled
    INTERSTITIAL_COOLDOWN_MS: 5 * 60 * 1000, // 5 min between exit ads

    prerollTimer: null,
    prerollSecondsLeft: 0,
    playbackStartTime: 0,
    onPrerollCompleteCallback: null,

    // ── Frequency cap helpers ───────────────────────────────────────────────
    _getLastTime(key) {
        try { return parseInt(localStorage.getItem(key) || '0', 10); } catch { return 0; }
    },
    _setLastTime(key) {
        try { localStorage.setItem(key, String(Date.now())); } catch { }
    },

    // ── Init (called once on page load) ────────────────────────────────────
    async init() {
        // Defer in-feed Adsterra iframe until after initial page load so browser spinner finishes immediately
        setTimeout(() => this._mountAdSlot('inFeedAdContainer'), 1200);
        // Run lightweight DOM bait check after page settles to detect adblockers
        setTimeout(() => {
            try {
                const bait = document.createElement('div');
                bait.className = 'adsbox ad-banner pub_300x250';
                bait.style.cssText = 'position:absolute;left:-9999px;top:-9999px;width:1px;height:1px;';
                document.body.appendChild(bait);
                requestAnimationFrame(() => {
                    const blocked = bait.offsetHeight === 0 || getComputedStyle(bait).display === 'none';
                    bait.remove();
                    if (blocked) this.onAdBlocked();
                });
            } catch { }
        }, 3500);
    },

    onAdBlocked() {
        if (sessionStorage.getItem('mv_adblock_dismissed') || document.getElementById('mvAdblockNotice')) return;
        const banner = document.createElement('div');
        banner.id = 'mvAdblockNotice';
        banner.style.cssText = 'position:fixed;bottom:74px;left:50%;transform:translateX(-50%);z-index:9990;background:rgba(15,23,42,0.96);border:1px solid rgba(56,189,248,0.4);color:#f8fafc;padding:10px 16px;border-radius:12px;display:flex;align-items:center;gap:12px;max-width:92vw;font-size:13px;box-shadow:0 8px 24px rgba(0,0,0,0.5);';
        banner.innerHTML = '<span>🛡️ AdBlocker detected — disable it or tap a sponsor to keep 1080p streaming free!</span>' +
            '<a href="https://uplcm.com/4/12213398" target="_blank" rel="noopener" style="background:#38BDF8;color:#06080D;font-weight:700;padding:5px 10px;border-radius:8px;text-decoration:none;white-space:nowrap;">Support</a>' +
            '<button type="button" onclick="sessionStorage.setItem(\'mv_adblock_dismissed\',\'1\');this.parentElement.remove();" style="background:none;border:none;color:#94a3b8;font-size:16px;cursor:pointer;padding:2px 6px;">✕</button>';
        document.body.appendChild(banner);
    },

    // ── Preroll ─────────────────────────────────────────────────────────────
    canShowPreroll() {
        const last = this._getLastTime('mv_last_preroll');
        return (Date.now() - last) >= this.AD_COOLDOWN_MS;
    },

    /**
     * Shows a 5-second skippable preroll overlay, then calls onComplete.
     * IMPORTANT: onComplete is ALWAYS called — either immediately (if capped)
     * or after the user skips / countdown expires. The stream should start
     * buffering in the background as soon as this function is called.
     */
    _mountAdSlot(slotId) {
        const el = document.getElementById(slotId);
        if (!el) return;
        const ts = Date.now();
        if (slotId === 'inFeedAdContainer') {
            el.innerHTML = [1, 2, 3].map((s) =>
                `<iframe title="Sponsored Banner ${s}" src="/static/ad_banner.html?slot=${s}&t=${ts}" width="320" height="50" scrolling="no" style="border:0;overflow:hidden;border-radius:8px;background:transparent;"></iframe>`
            ).join('');
            return;
        }
        el.innerHTML = `<iframe title="Sponsored Banner" src="/static/ad_banner.html?slot=1&t=${ts}" width="320" height="50" scrolling="no" style="border:0;overflow:hidden;border-radius:8px;background:transparent;"></iframe>`;
    },

    _unmountAdSlot(slotId) {
        const el = document.getElementById(slotId);
        if (el) el.innerHTML = '';
    },

    runPrerollIfEligible(onComplete) {
        if (!this.canShowPreroll()) {
            if (typeof onComplete === 'function') onComplete();
            return;
        }

        this._setLastTime('mv_last_preroll');
        this.onPrerollCompleteCallback = onComplete;
        this.prerollSecondsLeft = this.PREROLL_DURATION;
        this._mountAdSlot('prerollAdSlot');

        const overlay = document.getElementById('cinemaPrerollOverlay');
        const timerText = document.getElementById('prerollTimerText');
        const skipBtn = document.getElementById('prerollSkipBtn');
        const progressBar = document.getElementById('prerollProgressBar');

        if (!overlay) {
            // Overlay HTML missing — just call through
            if (typeof onComplete === 'function') onComplete();
            return;
        }

        // Show overlay
        overlay.style.display = 'flex';
        if (timerText) timerText.textContent = `Movie starts in ${this.prerollSecondsLeft}s`;
        if (skipBtn) { skipBtn.disabled = true; skipBtn.classList.remove('can-skip'); skipBtn.textContent = `Skip in ${this.prerollSecondsLeft}s`; }
        if (progressBar) { progressBar.style.transition = 'none'; progressBar.style.width = '100%'; }

        // Animate progress bar smoothly over the full duration
        requestAnimationFrame(() => {
            if (progressBar) {
                progressBar.style.transition = `width ${this.PREROLL_DURATION}s linear`;
                progressBar.style.width = '0%';
            }
        });

        // Tick countdown every second
        this.prerollTimer = setInterval(() => {
            this.prerollSecondsLeft--;
            if (this.prerollSecondsLeft <= 0) {
                clearInterval(this.prerollTimer);
                this.prerollTimer = null;
                if (timerText) timerText.textContent = 'Continue →';
                if (skipBtn) { skipBtn.disabled = false; skipBtn.classList.add('can-skip'); skipBtn.textContent = 'Continue →'; }
                // Auto-close after 2 more seconds if user does nothing
                setTimeout(() => this.dismissPreroll(), 2000);
            } else {
                if (timerText) timerText.textContent = `Movie starts in ${this.prerollSecondsLeft}s`;
                if (this.prerollSecondsLeft <= 2 && skipBtn) {
                    skipBtn.disabled = false;
                    skipBtn.classList.add('can-skip');
                    skipBtn.textContent = `Skip in ${this.prerollSecondsLeft}s`;
                } else if (skipBtn) {
                    skipBtn.textContent = `Skip in ${this.prerollSecondsLeft}s`;
                }
            }
        }, 1000);
    },

    dismissPreroll(fromUserClick = false) {
        if (this.prerollTimer) {
            clearInterval(this.prerollTimer);
            this.prerollTimer = null;
        }
        const overlay = document.getElementById('cinemaPrerollOverlay');
        if (overlay) overlay.style.display = 'none';
        this._unmountAdSlot('prerollAdSlot');

        if (fromUserClick) {
            try { window.open('https://uplcm.com/4/12213398', '_blank', 'noopener'); } catch { }
        }

        if (typeof this.onPrerollCompleteCallback === 'function') {
            const cb = this.onPrerollCompleteCallback;
            this.onPrerollCompleteCallback = null;
            cb();
        }
    },

    // ── Exit Interstitial ───────────────────────────────────────────────────
    canShowExitInterstitial() {
        const last = this._getLastTime('mv_last_exit_ad');
        return (Date.now() - last) >= this.INTERSTITIAL_COOLDOWN_MS;
    },

    showExitInterstitial() {
        if (!this.canShowExitInterstitial()) return;
        this._setLastTime('mv_last_exit_ad');
        const modal = document.getElementById('exitInterstitialModal');
        if (modal) {
            this._mountAdSlot('interstitialAdSlot');
            modal.style.display = 'flex';
            modal.classList.add('active');
        }
    },

    closeExitInterstitial(fromUserClick = false) {
        const modal = document.getElementById('exitInterstitialModal');
        if (modal) {
            modal.classList.remove('active');
            modal.style.display = 'none';
        }
        this._unmountAdSlot('interstitialAdSlot');
        if (fromUserClick) {
            try { window.open('https://asiafilm.org/4/c59f31c3db10b336a8c574304c2e9b41', '_blank', 'noopener'); } catch { }
        }
    },

    // ── Pause Smartlink Overlay ─────────────────────────────────────────────
    showPauseSmartlink() {
        const last = this._getLastTime('mv_last_pause_ad');
        if ((Date.now() - last) < 60000) return;
        const overlay = document.getElementById('pauseSmartlinkOverlay');
        if (!overlay) return;
        this._setLastTime('mv_last_pause_ad');
        this._mountAdSlot('pauseAdSlot');
        overlay.style.display = 'flex';
    },

    hidePauseSmartlink(openSmartlink = false) {
        const overlay = document.getElementById('pauseSmartlinkOverlay');
        if (overlay) overlay.style.display = 'none';
        this._unmountAdSlot('pauseAdSlot');
        if (openSmartlink) {
            try { window.open('https://uplcm.com/4/12213398', '_blank', 'noopener'); } catch { }
        }
    },

    // ── Social Bar (Adsterra) ───────────────────────────────────────────────
    showSocialBar() {
        if (sessionStorage.getItem('movieverse_social_bar_dismissed')) return;
        const bar = document.getElementById('adsterraSocialBar');
        if (bar) bar.style.display = 'flex';
    },

    dismissSocialBar() {
        sessionStorage.setItem('movieverse_social_bar_dismissed', 'true');
        const bar = document.getElementById('adsterraSocialBar');
        if (bar) bar.style.display = 'none';
    }
};

window.skipPrerollAd = () => AdEngine.dismissPreroll(true);
window.closeExitInterstitial = () => AdEngine.closeExitInterstitial(true);
window.resumeFromPauseAd = () => {
    AdEngine.hidePauseSmartlink(true);
    const v = document.getElementById('videoPlayer');
    if (v && v.paused) v.play().catch(() => { });
};
window.dismissSocialBar = (e) => {
    if (e) e.stopPropagation();
    AdEngine.dismissSocialBar();
};

// ─── INIT ───────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
    const safeRun = (fn, name) => {
        try { fn(); } catch (err) { console.warn(`Error running ${name}:`, err); }
    };
    safeRun(initNavigation, 'initNavigation');
    safeRun(initGlobalSearch, 'initGlobalSearch');
    safeRun(initPlyr, 'initPlyr');
    safeRun(initHeroCarousel, 'initHeroCarousel');
    safeRun(renderContinueWatching, 'renderContinueWatching');
    safeRun(loadHomeFeed, 'loadHomeFeed');
    safeRun(setupCatalogInfiniteScroll, 'setupCatalogInfiniteScroll');
    safeRun(renderApiPlayground, 'renderApiPlayground');
    safeRun(updateWatchlistBadge, 'updateWatchlistBadge');
    safeRun(initKeyboardShortcuts, 'initKeyboardShortcuts');
    safeRun(renderRecentSearchChips, 'renderRecentSearchChips');
    safeRun(() => AdEngine.init(), 'AdEngine.init');
    safeRun(() => {
        const dismissed = sessionStorage.getItem('movieverse_apk_banner_dismissed');
        const banner = document.getElementById('mobileApkBanner');
        if (banner && dismissed !== '1' && window.innerWidth <= 768) {
            banner.style.display = 'flex';
        }
    }, 'initMobileApkBanner');
});

// ─── MOBILE NAV ─────────────────────────────────────────────────────────────
function toggleMobileNav() {
    const nav = document.getElementById('mainNavLinks');
    if (nav) nav.classList.toggle('mobile-open');
}

function dismissMobileApkBanner() {
    const banner = document.getElementById('mobileApkBanner');
    if (banner) banner.style.display = 'none';
    sessionStorage.setItem('movieverse_apk_banner_dismissed', '1');
}

// ─── TAB SWITCHING ───────────────────────────────────────────────────────────
function switchTab(tabId) {
    currentTab = tabId;
    document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
    document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.mob-nav-item').forEach(b => b.classList.remove('active'));

    const nav = document.getElementById('mainNavLinks');
    if (nav) nav.classList.remove('mobile-open');

    const pane = document.getElementById(`tab-${tabId}`);
    if (pane) pane.classList.add('active');

    const btn = document.getElementById(`tabBtn-${tabId}`);
    if (btn) btn.classList.add('active');

    const mobBtn = document.getElementById(`mobTab-${tabId}`);
    if (mobBtn) mobBtn.classList.add('active');

    window.scrollTo({ top: 0, behavior: 'smooth' });

    if (tabId !== 'sports' && typeof _stopSportsPreviews === 'function') {
        _stopSportsPreviews();
    }
    if (tabId === 'movies' && !document.getElementById('moviesCatalogGrid').dataset.loaded) {
        loadMovies(1);
    } else if (tabId === 'series' && !document.getElementById('seriesCatalogGrid').dataset.loaded) {
        loadTVSeries(1);
    } else if (tabId === 'sports') {
        loadLiveSports(false);
    } else if (tabId === 'watchlist') {
        renderWatchlistGrid();
    }
}

function initNavigation() {
    document.addEventListener('keydown', (e) => {
        if (e.key === '/' && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'TEXTAREA') {
            e.preventDefault();
            const si = document.getElementById('globalSearchInput');
            if (si) { si.focus(); si.select(); }
        }
    });
}

// ─── HERO CAROUSEL (Daily Auto-Refresh, Manual Arrows, Dots & Touch Swipe) ─────
let heroSlidesList = [...HERO_SLIDES];
let isHeroAutoplayPaused = false;
let heroTouchStartX = 0;
let heroTouchEndX = 0;

let _geoRegionOverride = localStorage.getItem('mv_geo_region') || '';

function setGeoRegionOverride(cc) {
    _geoRegionOverride = (cc || '').trim().toUpperCase();
    if (_geoRegionOverride) localStorage.setItem('mv_geo_region', _geoRegionOverride);
    else localStorage.removeItem('mv_geo_region');
    fetchDailyHeroSlides();
    loadHomeFeed();
}

function _applyGeoRegionLabel(label) {
    const h = document.getElementById('trendingGeoTitle');
    if (h && label) {
        h.textContent = label === 'Global' ? '🔥 Trending Now' : `🔥 Top in ${label}`;
    }
    const sel = document.getElementById('geoRegionSelect');
    if (sel && sel.value !== _geoRegionOverride) {
        sel.value = _geoRegionOverride;
    }
}

async function fetchDailyHeroSlides() {
    try {
        const qs = _geoRegionOverride ? `?country=${encodeURIComponent(_geoRegionOverride)}` : '';
        const res = await fetch(`/api/hero-trending${qs}`);
        if (res.ok) {
            const data = await res.json();
            if (data.region_label) _applyGeoRegionLabel(data.region_label);
            if (data.items && data.items.length >= 3) {
                const seenSids = new Set();
                const merged = [];
                // Prioritize geo-targeted regional items first, then curated fallback slides
                const ordered = (_geoRegionOverride || (data.region && data.region !== 'global'))
                    ? [...(data.items || []), ...HERO_SLIDES]
                    : [...HERO_SLIDES, ...(data.items || [])];
                for (const it of ordered) {
                    const sid = String(it.subject_id || '');
                    if (sid && !seenSids.has(sid)) {
                        seenSids.add(sid);
                        merged.push(it);
                    }
                }
                heroSlidesList = merged.slice(0, 10);
                renderHeroDots();
                renderHeroSlide(0);
            }
        }
    } catch (e) {
        console.warn('Failed to fetch daily hero trending, using defaults:', e);
    }
}

function renderHeroDots() {
    const dotsWrap = document.getElementById('heroDots');
    if (!dotsWrap) return;
    dotsWrap.innerHTML = heroSlidesList.map((_, i) => `<span class="dot ${i === currentHeroIndex ? 'active' : ''}" onclick="switchHeroSlide(${i})"></span>`).join('');
}

function initHeroCarousel() {
    fetchDailyHeroSlides();
    renderHeroDots();
    renderHeroSlide(0);
    startHeroAutoplay();

    const banner = document.getElementById('heroBanner');
    if (!banner) return;

    // Pause autoplay on mouse hover (desktop)
    banner.addEventListener('mouseenter', () => { isHeroAutoplayPaused = true; });
    banner.addEventListener('mouseleave', () => { isHeroAutoplayPaused = false; });

    // Mouse drag support for desktop users
    let isMouseDown = false;
    let mouseStartX = 0;
    let mouseEndX = 0;

    banner.addEventListener('mousedown', (e) => {
        if (e.target.closest('button') || e.target.closest('a')) return;
        isMouseDown = true;
        isHeroAutoplayPaused = true;
        mouseStartX = e.clientX;
        mouseEndX = e.clientX;
        banner.style.cursor = 'grabbing';
    });

    window.addEventListener('mousemove', (e) => {
        if (!isMouseDown) return;
        mouseEndX = e.clientX;
    });

    window.addEventListener('mouseup', () => {
        if (!isMouseDown) return;
        isMouseDown = false;
        isHeroAutoplayPaused = false;
        banner.style.cursor = '';
        const diff = mouseEndX - mouseStartX;
        if (Math.abs(diff) > 40) {
            if (diff < 0) nextHeroSlide();
            else prevHeroSlide();
        }
    });

    // Touch swipe support using clientX for smooth mobile drag
    banner.addEventListener('touchstart', (e) => {
        if (e.target.closest('button') || e.target.closest('a')) return;
        isHeroAutoplayPaused = true;
        if (e.touches && e.touches[0]) {
            heroTouchStartX = e.touches[0].clientX;
            heroTouchEndX = e.touches[0].clientX;
        }
    }, { passive: true });

    banner.addEventListener('touchmove', (e) => {
        if (e.touches && e.touches[0]) {
            heroTouchEndX = e.touches[0].clientX;
        }
    }, { passive: true });

    banner.addEventListener('touchend', () => {
        isHeroAutoplayPaused = false;
        handleHeroSwipe();
    }, { passive: true });
}

function handleHeroSwipe() {
    const delta = heroTouchEndX - heroTouchStartX;
    if (Math.abs(delta) > 45) {
        if (delta < 0) {
            nextHeroSlide();
        } else {
            prevHeroSlide();
        }
    }
}

function startHeroAutoplay() {
    clearInterval(heroCarouselTimer);
    heroCarouselTimer = setInterval(() => {
        if (!isHeroAutoplayPaused) {
            nextHeroSlide();
        }
    }, 7000);
}

function prevHeroSlide() {
    currentHeroIndex = (currentHeroIndex - 1 + heroSlidesList.length) % heroSlidesList.length;
    renderHeroSlide(currentHeroIndex);
    startHeroAutoplay();
}

function nextHeroSlide() {
    currentHeroIndex = (currentHeroIndex + 1) % heroSlidesList.length;
    renderHeroSlide(currentHeroIndex);
    startHeroAutoplay();
}

function switchHeroSlide(index) {
    currentHeroIndex = index;
    renderHeroSlide(index);
    startHeroAutoplay();
}

function renderHeroSlide(index) {
    const slide = heroSlidesList[index];
    if (!slide) return;

    const backdrop = document.getElementById('heroBackdrop');
    const title = document.getElementById('heroTitle');
    const desc = document.getElementById('heroDesc');
    const ratingBadge = document.getElementById('heroRatingBadge');
    const genreBadge = document.getElementById('heroGenreBadge');
    const playBtn = document.getElementById('heroPlayBtn');
    const detailsBtn = document.getElementById('heroDetailsBtn');

    if (backdrop && slide.backdrop) {
        backdrop.style.backgroundImage = `url('${slide.backdrop}')`;
    }
    const displayTitle = slide.raw_title || slide.title || '';
    if (title) title.textContent = displayTitle;
    if (desc) desc.textContent = slide.desc || `Watch ${displayTitle} in 1080p Ultra HD streaming with 5.1 surround dubs and full cinema controls.`;
    if (ratingBadge) ratingBadge.textContent = `★ ${slide.rating} IMDb`;
    if (genreBadge) genreBadge.textContent = slide.genre || 'Action • Cinema';
    if (playBtn) playBtn.onclick = () => quickPlay(slide.subject_id, displayTitle);
    if (detailsBtn) detailsBtn.onclick = () => openDetailsModal(slide.subject_id);

    document.querySelectorAll('#heroDots .dot').forEach((d, i) => d.classList.toggle('active', i === index));
}

// ─── HORIZONTAL SHELF SCROLL CONTROLLER ───────────────────────────────────────
function scrollShelf(rowId, direction) {
    const row = document.getElementById(rowId);
    if (!row) return;
    const scrollAmount = Math.max(300, Math.floor(row.clientWidth * 0.75));
    row.scrollBy({ left: direction * scrollAmount, behavior: 'smooth' });
}

// ─── SKELETON HELPER ─────────────────────────────────────────────────────────
function renderSkeletons(container, count = 12) {
    if (!container) return;
    let html = '';
    for (let i = 0; i < count; i++) {
        html += `
            <div class="skeleton-card">
                <div class="skeleton-poster"></div>
                <div class="skeleton-body">
                    <div class="skeleton-line"></div>
                    <div class="skeleton-line short"></div>
                </div>
            </div>`;
    }
    container.innerHTML = html;
}

// ─── HOME STREAMING FEED (13 Curated Horizontal Rows, Zero Song Clutter) ───────
async function loadHomeFeed() {
    const shelfMap = [
        { id: 'trendingRow', key: 'trending', defaultType: 'Movie', countId: 'trendingCount' },
        { id: 'newReleasesRow', key: 'new_releases', defaultType: 'Movie' },
        { id: 'topRatedRow', key: 'top_rated', defaultType: 'Movie' },
        { id: 'hollywoodRow', key: 'hollywood', defaultType: 'Movie' },
        { id: 'seriesRow', key: 'series', defaultType: 'TV Series' },
        { id: 'actionRow', key: 'action', defaultType: 'Movie' },
        { id: 'scifiRow', key: 'scifi', defaultType: 'Movie' },
        { id: 'comedyRow', key: 'comedy', defaultType: 'Movie' },
        { id: 'horrorRow', key: 'horror', defaultType: 'Movie' },
        { id: 'bollywoodRow', key: 'bollywood', defaultType: 'Movie' },
        { id: 'indianDramasRow', key: 'indian_dramas', defaultType: 'TV Series' },
        { id: 'pakistaniDramasRow', key: 'pakistani_dramas', defaultType: 'TV Series' },
        { id: 'kdramaRow', key: 'kdrama', fallbackKey: 'asian_drama', defaultType: 'TV Series' },
        { id: 'southIndianRow', key: 'south_indian', defaultType: 'Movie' },
        { id: 'animeSeriesRow', key: 'anime_series', fallbackKey: 'anime', defaultType: 'TV Series' },
        { id: 'animeMoviesRow', key: 'anime_movies', fallbackKey: 'anime', defaultType: 'Movie' },
        { id: 'animeClassicRow', key: 'anime_classic', fallbackKey: 'anime_movies', defaultType: 'Movie' },
        { id: 'cartoonsRow', key: 'cartoons', defaultType: 'TV Series' },
        { id: 'asianDramaRow', key: 'asian_drama', defaultType: 'TV Series' }
    ];

    shelfMap.forEach(s => {
        const el = document.getElementById(s.id);
        if (el) renderSkeletons(el, 7);
    });

    try {
        const bustOnce = !sessionStorage.getItem('home_feed_loaded_v2');
        if (bustOnce) sessionStorage.setItem('home_feed_loaded_v2', '1');
        const qsParams = new URLSearchParams();
        if (bustOnce) qsParams.set('_bust', String(Date.now()));
        if (_geoRegionOverride) qsParams.set('country', _geoRegionOverride);
        const qsStr = qsParams.toString();
        const feedUrl = qsStr ? `/api/feed/home-curated?${qsStr}` : '/api/feed/home-curated';
        const res = await fetch(feedUrl);
        const feed = await res.json();
        if (feed.geo && feed.geo.label) _applyGeoRegionLabel(feed.geo.label);

        shelfMap.forEach(s => {
            const el = document.getElementById(s.id);
            if (!el) return;
            let items = feed[s.key] || [];
            if (!items.length && s.fallbackKey && feed[s.fallbackKey]) {
                items = feed[s.fallbackKey];
            }
            if (items.length) {
                el.innerHTML = items.map(item => {
                    const resolvedType = item.type || (item.subject_type === 2 ? 'TV Series' : (item.subject_type === 1 ? 'Movie' : s.defaultType));
                    return createMediaCardHtml({ ...item, type: resolvedType });
                }).join('');
                if (s.countId) {
                    const badge = document.getElementById(s.countId);
                    if (badge) badge.textContent = `${items.length} Titles`;
                }
            } else {
                el.innerHTML = '<div class="grid-loading">Content loading soon...</div>';
            }
        });

        // Backward compatibility for legacy grids if rendered
        const legacyGrid = document.getElementById('curatedGrid');
        if (legacyGrid && feed.trending) {
            legacyGrid.innerHTML = feed.trending.map(item => createMediaCardHtml({ ...item, type: 'Movie' })).join('');
        }
    } catch (err) {
        console.error('Failed to load home streaming feed:', err);
        shelfMap.forEach(s => {
            const el = document.getElementById(s.id);
            if (el) el.innerHTML = `<div class="grid-loading">Unable to load titles: ${escapeHtml(err.message)}</div>`;
        });
    }
}

function browseMoviesByCategory(cat) {
    switchTab('movies');
    filterMoviesCategory(cat);
}

function filterMoviesCategory(cat, btn) {
    currentMovieCategory = cat;
    document.querySelectorAll('#moviesCategoryBar .cat-pill').forEach(b => b.classList.remove('active'));
    if (btn) {
        btn.classList.add('active');
    } else {
        const target = Array.from(document.querySelectorAll('#moviesCategoryBar .cat-pill')).find(b => b.onclick && b.onclick.toString().includes(cat));
        if (target) target.classList.add('active');
    }
    loadMovies(1);
}

function filterSeriesCategory(cat, btn) {
    currentSeriesCategory = cat;
    document.querySelectorAll('#seriesCategoryBar .cat-pill').forEach(b => b.classList.remove('active'));
    if (btn) {
        btn.classList.add('active');
    } else {
        const target = Array.from(document.querySelectorAll('#seriesCategoryBar .cat-pill')).find(b => b.onclick && b.onclick.toString().includes(cat));
        if (target) target.classList.add('active');
    }
    loadTVSeries(1);
}

/**
 * Heuristic to detect music/song/non-movie entries that appear in movie feed
 */
function isMusicEntry(item) {
    if (!item || !item.title) return false;
    if (item.subject_type === 6) return true;
    const t = item.title.toUpperCase();
    const musicPatterns = [
        'OFFICIAL MUSIC VIDEO', 'OFFICIAL MV', '- MV', 'MV)', 'VIDEO MIX',
        'CLUB BANGER', 'BONGO MIX', 'NAIJA MUSIC', 'AFROBEAT', 'AMAPIANO MIX',
        '(OFFICIAL AUDIO)', '(LYRICS VIDEO)', '(LYRIC VIDEO)', 'AUDIO SONG', 'VIDEO SONG'
    ];
    return musicPatterns.some(k => t.includes(k));
}

// ─── MOVIES CATALOG (Infinite Scroll & Multi-Page Pagination) ─────────────────
let isMoviesLoadingMore = false;
let isSeriesLoadingMore = false;

async function loadMovies(page = 1, sort = moviesSort, append = false) {
    if (append && isMoviesLoadingMore) return;
    moviesPage = page;
    moviesSort = sort;
    const grid = document.getElementById('moviesCatalogGrid');
    const indicator = document.getElementById('moviesPageIndicator');
    const prevBtn = document.getElementById('moviesPrevBtn');
    const loadMoreBtn = document.getElementById('moviesLoadMoreBtn');

    if (!append) {
        renderSkeletons(grid, 18);
        grid.dataset.loaded = 'true';
    } else {
        isMoviesLoadingMore = true;
        if (loadMoreBtn) {
            const txt = loadMoreBtn.querySelector('.load-more-text');
            const sp = loadMoreBtn.querySelector('.load-more-spinner');
            if (txt) txt.style.display = 'none';
            if (sp) sp.style.display = 'inline';
        }
    }

    try {
        const res = await fetch(`/movies?page=${page}&per_page=24&sort=${sort}&category=${currentMovieCategory}`);
        const data = await res.json();
        let items = (data.items || []).filter(item => item.title && !isMusicEntry(item));

        if (moviesGenreFilter !== 'ALL') {
            items = items.filter(i => (i.genre || '').toLowerCase().includes(moviesGenreFilter.toLowerCase()));
        }

        if (items.length) {
            const html = items.map(item => createMediaCardHtml({ ...item, type: 'Movie' })).join('');
            if (append) {
                grid.insertAdjacentHTML('beforeend', html);
            } else {
                grid.innerHTML = html;
            }
        } else if (!append) {
            grid.innerHTML = '<div class="grid-loading">No movies found in this category.</div>';
        }

        if (indicator) indicator.textContent = `Page ${page}`;
        if (prevBtn) prevBtn.disabled = page <= 1;
    } catch (err) {
        if (!append) grid.innerHTML = `<div class="grid-loading">Error: ${err.message}</div>`;
    } finally {
        isMoviesLoadingMore = false;
        if (loadMoreBtn) {
            const txt = loadMoreBtn.querySelector('.load-more-text');
            const sp = loadMoreBtn.querySelector('.load-more-spinner');
            if (txt) txt.style.display = 'inline';
            if (sp) sp.style.display = 'none';
        }
    }
}

function loadMoreMovies() {
    loadMovies(moviesPage + 1, moviesSort, true);
}

function filterByGenre(genre, type = 'movies', btn) {
    moviesGenreFilter = genre;
    document.querySelectorAll('#moviesGenreBar .genre-chip').forEach(c => c.classList.remove('active'));
    if (btn) btn.classList.add('active');
    loadMovies(1);
}

function changeMoviesPage(delta) {
    loadMovies(Math.max(1, moviesPage + delta));
}

function setMoviesSort(sort, btn) {
    document.querySelectorAll('#fpRecommend, #fpHot, #fpNew').forEach(b => b.classList.remove('active'));
    if (btn) btn.classList.add('active');
    loadMovies(1, sort);
}

// ─── TV SERIES CATALOG (Infinite Scroll & Multi-Page Pagination) ──────────────
async function loadTVSeries(page = 1, sort = seriesSort, append = false) {
    if (append && isSeriesLoadingMore) return;
    seriesPage = page;
    seriesSort = sort;
    const grid = document.getElementById('seriesCatalogGrid');
    const indicator = document.getElementById('seriesPageIndicator');
    const prevBtn = document.getElementById('seriesPrevBtn');
    const loadMoreBtn = document.getElementById('seriesLoadMoreBtn');

    if (!append) {
        renderSkeletons(grid, 18);
        grid.dataset.loaded = 'true';
    } else {
        isSeriesLoadingMore = true;
        if (loadMoreBtn) {
            const txt = loadMoreBtn.querySelector('.load-more-text');
            const sp = loadMoreBtn.querySelector('.load-more-spinner');
            if (txt) txt.style.display = 'none';
            if (sp) sp.style.display = 'inline';
        }
    }

    try {
        const res = await fetch(`/tv-series?page=${page}&per_page=24&sort=${sort}&category=${currentSeriesCategory}`);
        const data = await res.json();
        const items = (data.items || []).filter(item => item.title && !isMusicEntry(item));

        if (items.length) {
            const html = items.map(item => createMediaCardHtml({ ...item, type: 'TV Series' })).join('');
            if (append) {
                grid.insertAdjacentHTML('beforeend', html);
            } else {
                grid.innerHTML = html;
            }
        } else if (!append) {
            grid.innerHTML = '<div class="grid-loading">No series found on this page.</div>';
        }

        if (indicator) indicator.textContent = `Page ${page}`;
        if (prevBtn) prevBtn.disabled = page <= 1;
    } catch (err) {
        if (!append) grid.innerHTML = `<div class="grid-loading">Error: ${err.message}</div>`;
    } finally {
        isSeriesLoadingMore = false;
        if (loadMoreBtn) {
            const txt = loadMoreBtn.querySelector('.load-more-text');
            const sp = loadMoreBtn.querySelector('.load-more-spinner');
            if (txt) txt.style.display = 'inline';
            if (sp) sp.style.display = 'none';
        }
    }
}

function loadMoreSeries() {
    loadTVSeries(seriesPage + 1, seriesSort, true);
}

function changeSeriesPage(delta) {
    loadTVSeries(Math.max(1, seriesPage + delta));
}

// ─── CATALOG INFINITE SCROLL OBSERVER ─────────────────────────────────────────
function setupCatalogInfiniteScroll() {
    const movieSentinel = document.getElementById('moviesInfiniteSentinel');
    const seriesSentinel = document.getElementById('seriesInfiniteSentinel');

    if ('IntersectionObserver' in window) {
        const observer = new IntersectionObserver((entries) => {
            entries.forEach(entry => {
                if (entry.isIntersecting) {
                    if (entry.target.id === 'moviesInfiniteSentinel') {
                        const tabMovies = document.getElementById('tab-movies');
                        if (tabMovies && tabMovies.classList.contains('active')) {
                            loadMoreMovies();
                        }
                    } else if (entry.target.id === 'seriesInfiniteSentinel') {
                        const tabSeries = document.getElementById('tab-series');
                        if (tabSeries && tabSeries.classList.contains('active')) {
                            loadMoreSeries();
                        }
                    }
                }
            });
        }, { rootMargin: '350px' });

        if (movieSentinel) observer.observe(movieSentinel);
        if (seriesSentinel) observer.observe(seriesSentinel);
    }
}

// ─── MEDIA CARD HTML ─────────────────────────────────────────────────────────
function createMediaCardHtml(item) {
    const fallback = `data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="300" height="450" viewBox="0 0 300 450"><rect width="100%" height="100%" fill="%230d1020"/><text x="50%" y="44%" fill="%238b5cf6" font-family="sans-serif" font-size="16" font-weight="bold" text-anchor="middle">MovieVerse</text><text x="50%" y="54%" fill="%235a6480" font-family="sans-serif" font-size="11" text-anchor="middle">${encodeURIComponent((item.title || 'Cinema').slice(0, 22))}</text></svg>`;

    const poster = item.cover || fallback;
    const rating = item.rating || item.imdb_rating || '';
    const year = item.year || (item.release_date ? item.release_date.slice(0, 4) : '');

    // Robust detection of TV Series vs Movie
    const titleLower = (item.title || item.raw_title || '').toLowerCase();
    const hasSeriesPattern = /season\s*\d+|s\d{1,2}\b|tv\s*series|mini-series|complete\s*series|episode\s*\d+/i.test(titleLower);
    const isKnownSeries = /(breaking bad|better call saul|game of thrones|house of the dragon|stranger things|the mentalist|the boys|the last of us|succession|peaky blinders|the sopranos|the wire|chernobyl|fargo|true detective|sherlock|dexter|friends|the office|vikings|prison break|narcos|money heist|squid game|dark|westworld|black mirror|rick and morty|attack on titan|death note|jujutsu kaisen|demon slayer|naruto|one piece|bleach|chainsaw man|solo leveling|vinland saga|arcane|the mandalorian|loki|wandavision|daredevil|the walking dead)/i.test(titleLower);

    let type = item.type;
    if (isKnownSeries || hasSeriesPattern) {
        type = 'TV Series';
    } else if (!type || type === 'null' || type === 'undefined') {
        type = item.subject_type === 2 ? 'TV Series' : 'Movie';
    }
    const safeId = String(item.subject_id || '');

    // Extract audio dub badge from title or raw_title (e.g., [Hindi], [English], [Dual])
    const rawTitle = item.raw_title || item.title || '';
    let dubBadgeText = '';
    const langMatch = rawTitle.match(/\[(.*?)\]|\((.*?)\)/);
    if (langMatch) {
        const lang = (langMatch[1] || langMatch[2] || '').trim();
        if (lang && !['1080p', '720p', 'cam', 'hd', 'rip', '480p'].includes(lang.toLowerCase())) {
            dubBadgeText = _cleanDubDisplayName(lang);
        }
    } else if (item.dubs && item.dubs.length > 1) {
        const dubNames = item.dubs.map(d => _cleanDubDisplayName(d.lang_name || d.language || '')).filter(Boolean);
        const uniqueDubs = [...new Set(dubNames)];
        if (uniqueDubs.length > 1) {
            dubBadgeText = `${uniqueDubs.length} Audios`;
        }
    }
    const cleanTitle = (item.title || 'Untitled').replace(/\[.*?\]|\(.*?\)/g, '').trim();
    const safeTitle = escapeAttr(cleanTitle || 'Untitled');
    const fullTitle = rawTitle.trim() || cleanTitle || 'Untitled';

    const isComingSoon = Boolean(item.coming_soon || (item.release_date && item.release_date.slice(0, 10) > new Date().toISOString().slice(0, 10)));

    return `
        <div class="media-card" onclick="openDetailsModal('${safeId}')" id="card-${safeId}">
            <div class="poster-wrap">
                <img class="card-poster" src="${poster}" alt="${escapeHtml(fullTitle)}" decoding="async" onerror="this.src='${fallback}'">
                ${rating ? `<span class="card-badge-rating">★ ${rating}</span>` : ''}
                <span class="card-badge-type">${type}</span>
                ${dubBadgeText ? `<span class="card-badge-dub" title="${escapeAttr(dubBadgeText)}">🎙 ${escapeHtml(dubBadgeText)}</span>` : ''}
                ${isComingSoon ? `<span class="card-badge-coming-soon">⏳ Coming Soon</span>` : ''}
                ${isComingSoon ? `
                <div class="card-overlay-btn" onclick="event.stopPropagation(); showToast('${safeTitle} is coming soon (not released yet)', 'info');">
                    <div class="play-circle play-circle-locked" title="Coming Soon">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
                    </div>
                </div>` : `
                <div class="card-overlay-btn" onclick="event.stopPropagation(); quickPlay('${safeId}', '${safeTitle}')">
                    <div class="play-circle">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg>
                    </div>
                </div>`}
            </div>
            <div class="card-body">
                <h3 class="card-title" title="${escapeHtml(fullTitle)}">
                    ${escapeHtml(cleanTitle)}
                    ${dubBadgeText ? `<span class="card-badge-audio">${escapeHtml(dubBadgeText)}</span>` : ''}
                    ${isComingSoon ? `<span class="badge-text-coming-soon">Coming Soon</span>` : ''}
                </h3>
                <div class="card-meta">
                    ${year ? `<span>${year}</span>` : ''}
                    ${dubBadgeText ? `<span class="card-meta-dub" title="${escapeAttr(dubBadgeText)}">🎙 ${escapeHtml(dubBadgeText)}</span>` : ''}
                </div>
            </div>
        </div>`;
}

// ─── GLOBAL SEARCH ────────────────────────────────────────────────────────────
function initGlobalSearch() {
    const input = document.getElementById('globalSearchInput');
    const dropdown = document.getElementById('autocompleteDropdown');
    let debounceTimer = null;

    if (!input || !dropdown) return;

    input.addEventListener('input', (e) => {
        clearTimeout(debounceTimer);
        const q = e.target.value.trim();
        if (q.length < 2) { dropdown.style.display = 'none'; return; }

        debounceTimer = setTimeout(async () => {
            try {
                const res = await fetch(`/search/suggest?q=${encodeURIComponent(q)}`);
                const data = await res.json();
                const suggestions = (data.suggestions || []).filter(s => s.title);
                if (!suggestions.length) { dropdown.style.display = 'none'; return; }

                dropdown.innerHTML = suggestions.slice(0, 8).map(s => {
                    const sid = (s.subject_id && s.subject_id !== 'None') ? s.subject_id : '';
                    const poster = s.cover ? `<img class="ac-thumb" src="${s.cover}" alt="" onerror="this.style.display='none'">` : '<div class="ac-thumb" style="display:flex;align-items:center;justify-content:center;color:var(--violet)">🎬</div>';
                    const typeBadge = s.type ? `<span class="badge ${(s.type === 'Series' || s.type === 'TV Series') ? 'badge-primary' : 'badge-outline'} ac-badge">${escapeHtml(s.type)}</span>` : '';
                    const ratingBadge = s.rating ? `<span class="ac-rating">★ ${s.rating}</span>` : '';
                    const yearSpan = s.year ? `<span class="ac-year">${s.year}</span>` : '';
                    const csBadge = s.coming_soon ? '<span class="badge-text-coming-soon">Coming Soon</span>' : '';
                    return `
                        <div class="autocomplete-item" onclick="selectSuggestion('${sid}', '${escapeAttr(s.title || '')}')">
                            ${poster}
                            <div class="ac-info">
                                <div class="ac-title">${escapeHtml(s.title || '')} ${csBadge}</div>
                                <div class="ac-meta-row">${typeBadge} ${ratingBadge} ${yearSpan}</div>
                            </div>
                        </div>`;
                }).join('');
                dropdown.style.display = 'block';
            } catch {
                dropdown.style.display = 'none';
            }
        }, 250);
    });

    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            const q = input.value.trim();
            dropdown.style.display = 'none';
            if (q) performFullSearch(q);
        } else if (e.key === 'Escape') {
            dropdown.style.display = 'none';
        }
    });

    const searchIcon = document.querySelector('.search-container .search-icon');
    if (searchIcon) {
        searchIcon.style.cursor = 'pointer';
        searchIcon.title = 'Click to search';
        searchIcon.addEventListener('click', () => {
            const q = input.value.trim();
            dropdown.style.display = 'none';
            if (q) performFullSearch(q);
        });
    }

    document.addEventListener('click', (e) => {
        if (!e.target.closest('.search-container')) dropdown.style.display = 'none';
    });
}

function selectSuggestion(subjectId, title) {
    document.getElementById('autocompleteDropdown').style.display = 'none';
    if (!subjectId || subjectId === 'None' || subjectId === 'undefined') {
        const input = document.getElementById('globalSearchInput');
        if (input) input.value = title;
        performFullSearch(title);
    } else {
        openDetailsModal(subjectId);
    }
}

async function performFullSearch(query) {
    saveRecentSearch(query);
    switchTab('search');
    const subtitle = document.getElementById('searchSubtitle');
    const grid = document.getElementById('searchResultsGrid');
    if (subtitle) subtitle.textContent = `Results for "${escapeHtml(query)}"`;
    renderSkeletons(grid, 12);

    try {
        const res = await fetch(`/search?q=${encodeURIComponent(query)}&page=1&per_page=20`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const results = (data.results || []).filter(r => r.title && !isMusicEntry(r));

        if (results.length) {
            grid.innerHTML = results.map(item => createMediaCardHtml(item)).join('');
        } else {
            grid.innerHTML = `<div class="grid-loading">No results found for "${escapeHtml(query)}"</div>`;
        }
        // Scroll to results
        setTimeout(() => grid.scrollIntoView({ behavior: 'smooth', block: 'start' }), 100);
    } catch (err) {
        grid.innerHTML = `<div class="grid-loading">Search failed: ${err.message}</div>`;
    }
}

// ─── RECENT SEARCHES ──────────────────────────────────────────────────────────
function getRecentSearches() {
    try { return JSON.parse(localStorage.getItem('movieverse_recent_searches') || '[]'); } catch { return []; }
}

function saveRecentSearch(query) {
    if (!query || query.length < 2) return;
    let recent = getRecentSearches().filter(q => q.toLowerCase() !== query.toLowerCase());
    recent.unshift(query);
    localStorage.setItem('movieverse_recent_searches', JSON.stringify(recent.slice(0, 8)));
    renderRecentSearchChips();
}

function renderRecentSearchChips() {
    const container = document.getElementById('recentSearchChips');
    if (!container) return;
    const recent = getRecentSearches();
    if (!recent.length) {
        container.innerHTML = '';
        const wrapper = document.getElementById('recentSearchesRow');
        if (wrapper) wrapper.style.display = 'none';
        return;
    }
    const wrapper = document.getElementById('recentSearchesRow');
    if (wrapper) wrapper.style.display = 'flex';
    container.innerHTML = recent.map(q => `
        <button class="recent-chip" onclick="document.getElementById('globalSearchInput').value='${escapeAttr(q)}'; performFullSearch('${escapeAttr(q)}')">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="12 8 12 12 14 14"/><path d="M3.05 11a9 9 0 1 0 .5-4.5"/><polyline points="3 3 3 9 9 9"/></svg>
            ${escapeHtml(q)}
        </button>`).join('');
}

// ─── STREAM RESOLVER ─────────────────────────────────────────────────────────
function setResolverPreset(id, se = 0, ep = 0, title = '') {
    document.getElementById('resolverSubjectInput').value = id;
    document.getElementById('resolverSeasonInput').value = se;
    document.getElementById('resolverEpisodeInput').value = ep;
    if (title) showToast(`Preset: ${title}`);
}

async function executeResolver() {
    const subjectIdRaw = document.getElementById('resolverSubjectInput').value.trim();
    const se = parseInt(document.getElementById('resolverSeasonInput').value) || 0;
    const ep = parseInt(document.getElementById('resolverEpisodeInput').value) || 0;

    if (!subjectIdRaw) { showToast('Please enter a Title or Subject ID', 'error'); return; }

    const resultsContainer = document.getElementById('resolverResults');
    resultsContainer.style.display = 'flex';
    const streamsListEl = document.getElementById('streamsList');
    const captionsListEl = document.getElementById('captionsList');
    streamsListEl.innerHTML = '<div style="padding:18px;color:var(--text-muted)"><div class="loading-spinner" style="margin-right:12px;vertical-align:middle;"></div>Resolving streams…</div>';
    captionsListEl.innerHTML = '<div style="padding:18px;color:var(--text-muted)">Fetching subtitles…</div>';

    try {
        let subjectId = subjectIdRaw;
        if (!/^\d{10,}$/.test(subjectIdRaw)) {
            const searchRes = await fetch(`/search?q=${encodeURIComponent(subjectIdRaw)}&per_page=1`).then(r => r.json());
            const first = (searchRes.results || [])[0];
            if (first && first.subject_id) {
                subjectId = first.subject_id;
                document.getElementById('resolverSubjectInput').value = subjectId;
            } else {
                throw new Error(`Could not find: "${subjectIdRaw}"`);
            }
        }

        currentPlayingSubjectId = subjectId;
        currentSeason = se;
        currentEpisode = ep;

        // Parallel fetch for speed
        const [streamRes, captionRes, detailRes, episodeRes] = await Promise.allSettled([
            fetch(`/api/stream/${subjectId}?se=${se}&ep=${ep}`).then(r => r.json()),
            fetch(`/api/stream/${subjectId}/captions?se=${se}&ep=${ep}`).then(r => r.json()),
            fetch(`/detail/${subjectId}`).then(r => r.json()),
            fetch(`/episodes/${subjectId}`).then(r => r.json())
        ]);

        const streamData = streamRes.status === 'fulfilled' ? streamRes.value : { streams: [] };
        const captionData = captionRes.status === 'fulfilled' ? captionRes.value : { captions: [] };
        const detail = detailRes.status === 'fulfilled' ? detailRes.value : null;
        const episodeData = episodeRes.status === 'fulfilled' ? episodeRes.value : null;

        const rawStreams = streamData.streams || [];
        const cleanStreams = rawStreams.filter(s => !isNoticeStream(s));
        activeStreamList = cleanStreams.length > 0 ? cleanStreams : rawStreams;
        activeCaptionList = captionData.captions || [];
        // Always take the LARGEST dubs list from stream or detail response
        const _sDubs = streamData.dubs || [];
        const _dDubs = (detail && detail.dubs) ? detail.dubs : [];
        activeDubsList = (_sDubs.length >= _dDubs.length && _sDubs.length > 0) ? _sDubs : (_dDubs.length > 0 ? _dDubs : []);
        currentTitleDubs = activeDubsList;
        activeMediaMeta = detail;
        // Track the true original language subject_id (may differ from current subject if this is a dub entry)
        activeOriginalSubjectId = (detail && detail.original_subject_id) ? String(detail.original_subject_id) : String(subjectId);

        // Populate Media Overview
        if (detail && detail.title) {
            document.getElementById('resolverMediaTitle').textContent = detail.title;
            document.getElementById('resolverMediaDesc').textContent = detail.description || 'No synopsis available.';
            document.getElementById('resolverMediaType').textContent = detail.type || 'Movie';
            document.getElementById('resolverMediaRating').textContent = `★ ${detail.imdb_rating || 'N/A'}`;
            document.getElementById('resolverMediaYear').textContent = detail.release_date ? detail.release_date.slice(0, 4) : '';
            document.getElementById('resolverMediaMeta').textContent = [detail.duration, detail.genre, detail.language ? `${detail.language}` : null].filter(Boolean).join(' • ');
            const posterEl = document.getElementById('resolverPoster');
            if (detail.cover) { posterEl.src = detail.cover; posterEl.style.display = 'block'; }
        }

        // Audio Dubs in Resolver
        const dubsRow = document.getElementById('resolverAudioDubsRow');
        const dubsPills = document.getElementById('resolverDubsPills');
        if (activeDubsList && activeDubsList.length > 0) {
            dubsRow.style.display = 'flex';
            const origId = activeOriginalSubjectId || subjectId;
            dubsPills.innerHTML = activeDubsList.map(d => {
                const isActive = (String(d.subject_id) === String(currentPlayingSubjectId)) ||
                    (!currentPlayingSubjectId && (d.original || String(d.subject_id) === String(origId)));
                let name = d.lang_name || d.language || 'Audio Track';
                if (d.original && !name.toLowerCase().includes('original')) {
                    name = `${name} (Original)`;
                }
                return `<button class="dub-pill ${isActive ? 'active' : ''}" onclick="switchAudioDub('${d.subject_id}', '${escapeAttr(name)}')">${escapeHtml(name)}</button>`;
            }).join('');
        } else {
            dubsRow.style.display = 'none';
        }

        // Episodes Navigator
        const seriesNavContainer = document.getElementById('seriesNavigatorContainer');
        const seasons = episodeData ? episodeData.seasons : null;
        if (seasons && seasons.length > 0) {
            seriesNavContainer.style.display = 'block';
            document.getElementById('seriesTotalSeasons').textContent = `${seasons.length} Season${seasons.length > 1 ? 's' : ''}`;
            renderSeasonTabs(subjectId, seasons, se, ep);
        } else {
            seriesNavContainer.style.display = 'none';
        }

        // Render Streams
        document.getElementById('streamCount').textContent = activeStreamList.length;
        if (!activeStreamList.length) {
            streamsListEl.innerHTML = '<div style="padding:16px;color:var(--text-muted)">No streams found. Try Season 1 Episode 1 for series.</div>';
        } else {
            streamsListEl.innerHTML = activeStreamList.map((s, i) => {
                const is1080 = s.quality && s.quality.includes('1080');
                const sizeText = s.size_mb > 0 ? `${s.size_mb} MB` : 'DASH Adaptive';
                const safeStream = encodeURIComponent(JSON.stringify(s));
                return `
                <div class="stream-row-item">
                    <div class="stream-meta-left">
                        <span class="badge-res ${is1080 ? 'hd-1080' : ''}">${s.quality || 'HD'}</span>
                        <span class="stream-format-name">${s.format || 'MP4'}</span>
                        <span class="stream-info-tag">${sizeText}</span>
                        <span class="stream-info-tag">${s.codec || 'h264'}</span>
                        <span class="stream-info-tag" style="color:var(--text-dim);font-size:11px">${(s.source || '').split('(')[0].trim()}</span>
                    </div>
                    <div class="stream-actions">
                        <button class="btn btn-primary btn-sm" onclick="playInCinemaModal('${safeStream}')">
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg>
                            Play
                        </button>
                        <button class="btn btn-ghost btn-sm" onclick="copyStreamUrl('${s.url}')">Copy URL</button>
                    </div>
                </div>`;
            }).join('');
        }

        // Render Captions
        document.getElementById('captionCount').textContent = activeCaptionList.length;
        if (!activeCaptionList.length) {
            captionsListEl.innerHTML = '<div style="padding:16px;color:var(--text-muted)">No subtitle tracks found for this title.</div>';
        } else {
            captionsListEl.innerHTML = activeCaptionList.map(c => `
                <div class="caption-chip">
                    <span style="font-weight:600;">${escapeHtml(c.language || 'Unknown')}</span>
                    <a href="${c.url}" target="_blank" download>Download .SRT</a>
                </div>`).join('');
        }

        showToast(`✓ ${activeStreamList.length} stream${activeStreamList.length !== 1 ? 's' : ''} resolved`);

    } catch (err) {
        streamsListEl.innerHTML = `<div style="padding:16px;color:var(--rose)">Error: ${escapeHtml(err.message)}</div>`;
        showToast(err.message, 'error');
    }
}

// ─── AUDIO DUB SWITCHER ───────────────────────────────────────────────────────
// ─── ROBUST PLAYBACK RESUME UTILITY (FOR AUDIO / QUALITY / SERVER SWITCH) ────
function safelyResumePlaybackAt(targetTime) {
    if (!targetTime || targetTime <= 0) return;
    const video = getCinemaVideoElement();
    if (!video) return;

    let seekDone = false;
    let attempts = 0;

    const trySeek = () => {
        if (seekDone) return;
        const currentV = getCinemaVideoElement();
        if (!currentV) return;

        // When readyState >= 1 (HAVE_METADATA), the duration is known and seeking is allowed
        if (currentV.readyState >= 1) {
            try {
                currentV.currentTime = targetTime;
                if (plyrInstance) {
                    try { plyrInstance.currentTime = targetTime; } catch { }
                }
                seekDone = true;
                currentV.play().catch(() => { });
            } catch (e) { }
        }
    };

    video.addEventListener('loadedmetadata', trySeek);
    video.addEventListener('canplay', trySeek);
    video.addEventListener('playing', trySeek);

    const interval = setInterval(() => {
        attempts++;
        if (seekDone || attempts > 35) {
            clearInterval(interval);
            video.removeEventListener('loadedmetadata', trySeek);
            video.removeEventListener('canplay', trySeek);
            video.removeEventListener('playing', trySeek);
            return;
        }
        trySeek();
    }, 200);
}

function _waitForMediaPlayback(video, resumeTime, wasPaused, token, timeoutMs = 12000) {
    return new Promise((resolve) => {
        if (!video) return resolve(false);
        let settled = false;
        let startTime = Number(video.currentTime || 0);
        let sawCanPlay = false;

        const cleanup = () => {
            clearTimeout(timer);
            video.removeEventListener('canplay', onCanPlay);
            video.removeEventListener('playing', onPlaying);
            video.removeEventListener('timeupdate', onTimeUpdate);
            video.removeEventListener('error', onError);
        };
        const finish = (ok) => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(ok);
        };

        const timer = setTimeout(() => {
            if (token !== window._audioSwitchToken) return finish(false);
            if (sawCanPlay && video.readyState >= 2) return finish(true);
            finish(false);
        }, timeoutMs);

        const onCanPlay = () => {
            if (token !== window._audioSwitchToken) return finish(false);
            sawCanPlay = true;
            if (resumeTime > 0 && Math.abs((video.currentTime || 0) - resumeTime) > 1.5) {
                try { video.currentTime = resumeTime; } catch { }
            }
            if (wasPaused) {
                return finish(true);
            }
            try {
                const p = video.play();
                if (p && typeof p.then === 'function') {
                    p.then(() => {
                        if (token === window._audioSwitchToken && video.readyState >= 2) finish(true);
                    }).catch(() => { });
                }
            } catch { }
        };
        const onPlaying = () => {
            if (token !== window._audioSwitchToken) return finish(false);
            sawCanPlay = true;
            startTime = Number(video.currentTime || 0);
            if (video.readyState >= 2 && !video.paused) {
                finish(true);
            }
        };
        const onTimeUpdate = () => {
            if (token !== window._audioSwitchToken) return finish(false);
            if (video.readyState >= 2 && (Math.abs((video.currentTime || 0) - startTime) > 0.05 || !video.paused)) {
                finish(true);
            }
        };
        const onError = () => finish(false);

        video.addEventListener('canplay', onCanPlay);
        video.addEventListener('playing', onPlaying);
        video.addEventListener('timeupdate', onTimeUpdate);
        video.addEventListener('error', onError);
    });
}

async function switchAudioDub(dubSubjectId, langName) {
    if (!dubSubjectId || String(dubSubjectId) === String(currentPlayingSubjectId)) return;

    if (window._audioSwitchAbortController) {
        try { window._audioSwitchAbortController.abort(); } catch { }
    }
    const controller = new AbortController();
    window._audioSwitchAbortController = controller;
    const myToken = (window._audioSwitchToken = (window._audioSwitchToken || 0) + 1);

    showToast(`Checking audio: ${langName}…`);

    const video = getCinemaVideoElement();
    let resumeTime = 0;
    if (video && isFinite(video.currentTime) && video.currentTime > 0) {
        resumeTime = video.currentTime;
    } else if (plyrInstance && typeof plyrInstance.currentTime === 'number' && isFinite(plyrInstance.currentTime) && plyrInstance.currentTime > 0) {
        resumeTime = plyrInstance.currentTime;
    }
    const wasPaused = video ? Boolean(video.paused) : false;

    // Snapshot complete previous state BEFORE touching anything
    const prevSubjectId = currentPlayingSubjectId;
    const prevStream = currentPlayingStream;
    const prevStreamList = [...(activeStreamList || [])];
    const prevTitle = activeMediaMeta?.title || '';
    const prevDubBadge = document.getElementById('inPlayerDubBadge')?.textContent || 'Original Audio ▾';
    const prevSettingsAudio = document.getElementById('settingsValAudio')?.textContent || 'Original Audio';
    const prevInPlayerAudioText = document.getElementById('inPlayerCurrentAudioText')?.textContent || 'Audio: Original Audio';
    const preservedDubsList = (activeDubsList || []).map(d => ({ ...d }));

    // Mark target dub as checking while keeping current audio & badge active
    activeDubsList = preservedDubsList.map(d =>
        String(d.subject_id) === String(dubSubjectId) ? { ...d, verification_status: 'checking' } : d
    );
    renderSettingsAudioList(activeDubsList);
    renderInPlayerAudioPopover();

    const restorePreviousState = (markStatus) => {
        activeDubsList = preservedDubsList.map(d =>
            String(d.subject_id) === String(dubSubjectId)
                ? { ...d, verification_status: markStatus }
                : d
        );
        currentTitleDubs = activeDubsList;
        currentPlayingSubjectId = prevSubjectId;
        currentPlayingStream = prevStream;
        activeStreamList = prevStreamList;
        if (activeMediaMeta) activeMediaMeta.title = prevTitle;
        safeText('inPlayerTitle', prevTitle);
        safeText('inPlayerDubBadge', prevDubBadge);
        safeText('settingsValAudio', prevSettingsAudio);
        safeText('inPlayerCurrentAudioText', prevInPlayerAudioText);
        renderSettingsAudioList(activeDubsList);
        renderInPlayerAudioPopover();
    };

    try {
        const res = await fetch(`/api/stream/${encodeURIComponent(dubSubjectId)}?se=${currentSeason}&ep=${currentEpisode}&strict=1`, {
            signal: controller.signal,
        }).then(r => r.json());
        if (myToken !== window._audioSwitchToken) return;

        // Enforce strict version identity (never accept silent cross-language substitution)
        if (res.resolved_subject_id && String(res.resolved_subject_id) !== String(dubSubjectId)) {
            restorePreviousState('unavailable');
            showToast(`${langName} audio is unavailable — keeping current audio`, 'warning');
            return;
        }

        let resolvedStreams = res.streams || [];
        // Never route Tier-2 t2m: pseudo-IDs through MovieBox client-side direct resolver
        if (resolvedStreams.length === 0 && !String(dubSubjectId).startsWith('t2m:')) {
            const clientDetailPath = res.detail_path || '';
            const clientToken = res.token || '';
            const clientStreams = await clientResolveDirectStreams(dubSubjectId, currentSeason, currentEpisode, clientDetailPath, clientToken);
            if (myToken !== window._audioSwitchToken) return;
            if (clientStreams && clientStreams.length > 0) {
                resolvedStreams = clientStreams;
            }
        }

        if (resolvedStreams.length === 0) {
            restorePreviousState('unavailable');
            showToast(`${langName} audio is unavailable — keeping current audio`, 'warning');
            return;
        }

        const playableStreams = resolvedStreams.filter(s => s && s.format !== 'DASH' && !String(s.url || '').includes('.mpd'));
        const listToUse = playableStreams.length > 0 ? playableStreams : resolvedStreams;
        const streamToPlay = listToUse.find(s => (s.quality === '1080p' || s.quality === '720p') && (!s.codec || s.codec.toLowerCase().includes('h264')))
            || listToUse.find(s => s.quality === '1080p')
            || listToUse.find(s => s.quality === '720p')
            || listToUse[0];

        const cleanBase = prevTitle
            .replace(/\s*\[(?:English|Hindi|Tamil|Telugu|Korean|Japanese|Spanish|French|German|Italian|Chinese|Russian|Arabic|Portuguese|Original|Dubbed|Subbed)[^\]]*\]/gi, '')
            .replace(/\s*\((?:English|Hindi|Tamil|Telugu|Korean|Japanese|Spanish|French|German|Italian|Chinese|Russian|Arabic|Portuguese|Dubbed|Subbed)[^\)]*\)/gi, '')
            .trim();
        const updatedTitle = langName && !langName.toLowerCase().includes('original')
            ? `${cleanBase} [${langName}]`
            : cleanBase;

        // Start loading replacement stream & wait for real playback confirmation before committing state
        const playWait = _waitForMediaPlayback(video, resumeTime, wasPaused, myToken, 12000);
        currentPlayingStream = streamToPlay;
        tryDirectThenProxy(streamToPlay, updatedTitle, resumeTime);
        const playOk = await playWait;
        if (myToken !== window._audioSwitchToken) return;

        if (!playOk) {
            // Replacement stream failed to load/play -> restore previous working stream!
            if (prevStream) {
                currentPlayingStream = prevStream;
                tryDirectThenProxy(prevStream, prevTitle, resumeTime);
            }
            restorePreviousState('verified');
            showToast(`Failed to play ${langName} — restored previous audio`, 'warning');
            return;
        }

        // Playback verified -> commit new subject ID, stream list, badges, and toast
        activeStreamList = resolvedStreams;
        currentPlayingSubjectId = dubSubjectId;
        const mergedDubs = [...preservedDubsList];
        for (const nd of (res.dubs || [])) {
            if (nd && nd.subject_id && nd.verification_status === 'verified' && !mergedDubs.some(d => String(d.subject_id) === String(nd.subject_id))) {
                mergedDubs.push(nd);
            }
        }
        activeDubsList = mergedDubs.map(d =>
            String(d.subject_id) === String(dubSubjectId) ? { ...d, verification_status: 'verified' } : d
        );
        currentTitleDubs = activeDubsList;

        if (activeMediaMeta) activeMediaMeta.title = updatedTitle;
        safeText('inPlayerTitle', updatedTitle);
        safeText('inPlayerDubBadge', `${langName} ▾`);
        safeText('inPlayerCurrentAudioText', `Audio: ${langName}`);
        safeText('settingsValAudio', langName);
        safeText('settingsValQuality', streamToPlay.quality || '1080p');
        safeText('inPlayerQualityBadge', `${streamToPlay.quality || '1080p'} ▾`);
        renderSettingsAudioList(activeDubsList);
        renderInPlayerAudioPopover();
        renderSettingsQualityList(listToUse, streamToPlay);

        fetch(`/api/stream/${encodeURIComponent(dubSubjectId)}/captions?se=${currentSeason}&ep=${currentEpisode}`)
            .then(r => r.json())
            .then(cRes => {
                if (myToken !== window._audioSwitchToken) return;
                if (cRes && cRes.captions && cRes.captions.length > 0) {
                    const existingUrls = new Set((activeCaptionList || []).map(c => c.url));
                    const existingLangs = new Set((activeCaptionList || []).map(c => String(c.language || c.code || '').replace(/\s*\(.*?\)/g, '').trim().toLowerCase()));
                    const newCaptions = cRes.captions.filter(c => {
                        const nl = String(c.language || c.code || '').replace(/\s*\(.*?\)/g, '').trim().toLowerCase();
                        return !existingUrls.has(c.url) && (!nl || !existingLangs.has(nl));
                    });
                    activeCaptionList = [...newCaptions, ...(activeCaptionList || [])];
                    renderSettingsSubsList(activeCaptionList);
                }
            })
            .catch(() => { });

        showToast(`Switched to ${langName}`, 'success');
    } catch (err) {
        if (err && err.name === 'AbortError') return;
        if (myToken !== window._audioSwitchToken) return;
        // Preserve retryability on temporary network error
        restorePreviousState('verified');
        showToast(`Temporary error switching to ${langName} — keeping current audio`, 'error');
    }
}

// ─── SEASON/EPISODE TABS ─────────────────────────────────────────────────────
function renderSeasonTabs(subjectId, seasons, activeSe, activeEp) {
    const tabsContainer = document.getElementById('seasonTabsContainer');
    const episodesContainer = document.getElementById('episodesGridContainer');
    if (!tabsContainer || !episodesContainer) return;

    let selectedSeason = activeSe > 0 ? activeSe : (seasons[0] ? seasons[0].season : 1);

    tabsContainer.innerHTML = seasons.map(s => `
        <button class="season-tab-btn ${s.season === selectedSeason ? 'active' : ''}"
            onclick="selectSeason('${subjectId}', ${s.season}, ${s.episode_count}, this)">
            S${s.season} (${s.episode_count} eps)
        </button>`).join('');

    const cur = seasons.find(s => s.season === selectedSeason) || seasons[0];
    renderEpisodes(subjectId, cur.season, cur.episode_count, activeEp);
}

function selectSeason(subjectId, seasonNum, epCount, btn) {
    document.querySelectorAll('.season-tab-btn').forEach(b => b.classList.remove('active'));
    if (btn) btn.classList.add('active');
    renderEpisodes(subjectId, seasonNum, epCount, 1);
}

function renderEpisodes(subjectId, seasonNum, epCount, activeEp) {
    const container = document.getElementById('episodesGridContainer');
    if (!container) return;
    let html = '';
    for (let i = 1; i <= epCount; i++) {
        html += `
            <div class="episode-btn ${i === activeEp ? 'active' : ''}" onclick="selectAndResolveEpisode('${subjectId}', ${seasonNum}, ${i})">
                <span class="ep-num">Ep ${i}</span>
                <span class="ep-res-badge">HD</span>
            </div>`;
    }
    container.innerHTML = html;
}

function selectAndResolveEpisode(subjectId, seasonNum, episodeNum) {
    document.getElementById('resolverSubjectInput').value = subjectId;
    document.getElementById('resolverSeasonInput').value = seasonNum;
    document.getElementById('resolverEpisodeInput').value = episodeNum;
    document.querySelectorAll('#episodesGridContainer .episode-btn').forEach((b, i) => {
        b.classList.toggle('active', i + 1 === episodeNum);
    });
    showToast(`Loading S${seasonNum}E${episodeNum}…`);
    executeResolver();
}

// ─── STREAM WATCHDOG (startup 12s + mid-playback 45s stall detection) ───────────
let _streamWatchdogTimer = null;
let _streamStartupTimer = null;  // fires if live stream hangs on startup
let _liveFailedServerIds = new Set();

function isLiveSportPlayback() {
    return Boolean(currentPlayingSubjectId && String(currentPlayingSubjectId).startsWith('sport_'));
}

function switchToNextLiveServer(reason = 'error') {
    const list = Array.isArray(_testedServersList) ? _testedServersList : [];
    if (list.length <= 1) return false;

    const curId = currentSelectedServer || 'direct';
    _liveFailedServerIds.add(curId);
    const curItem = list.find(s => s.id === curId);
    if (curItem) curItem.status = 'down';

    const curIdx = list.findIndex(s => s.id === curId);
    let next = null;
    for (let step = 1; step < list.length; step++) {
        const cand = list[(Math.max(0, curIdx) + step) % list.length];
        if (cand && !_liveFailedServerIds.has(cand.id)) {
            next = cand;
            break;
        }
    }
    if (!next) {
        renderPlayerServerPills();
        renderInPlayerServerDropdown();
        hideBuffering();
        showToast('All live servers failed for this match. Try another match!', 'warning');
        return false;
    }

    const reasonText = reason === 'timeout' ? 'timed out' : (reason === 'stall' ? 'stalled' : 'failed');
    const nextChannel = (next.stream_meta && next.stream_meta.channel_name) || next.name;
    showToast(`${curItem?.name || 'Server'} ${reasonText} — switched to ${nextChannel}`, 'info');
    changePlayerServer(next.id);
    return true;
}

function startStreamWatchdog(ms = 60000) {
    clearStreamWatchdog();
    const isLive = isLiveSportPlayback();
    const waitMs = isLive ? Math.min(ms, 10000) : ms;
    _streamWatchdogTimer = setTimeout(() => {
        const video = getCinemaVideoElement();
        if (!video) return;
        if (isLive) {
            if (!video.paused && video.currentTime > 3 && video.readyState < 2) {
                console.warn('[LiveSports Watchdog] Mid-play stall detected after 10s – auto-switching server');
                switchToNextLiveServer('stall');
            } else {
                clearStreamWatchdog();
            }
            return;
        }
        // Only fire if truly stalled mid-playback with meaningful progress already made (>10s)
        if (!video.paused && video.readyState < 3 && video.currentTime > 10) {
            console.warn('[Watchdog] Mid-play stall detected after 10s of playback – triggering auto-fallback');
            window.triggerAutoStreamFallback && window.triggerAutoStreamFallback('stall');
        } else {
            clearStreamWatchdog();
        }
    }, waitMs);
}

// Startup watchdog: Auto-failover if stream never connects (readyState === 0) after 12s
function startStartupWatchdog() {
    clearStartupWatchdog();
    if (!isLiveSportPlayback() || (_testedServersList || []).length <= 1) return;
    const targetServer = currentSelectedServer || 'direct';
    _streamStartupTimer = setTimeout(() => {
        const video = getCinemaVideoElement();
        if (!video || (currentSelectedServer || 'direct') !== targetServer) return;
        if (video.readyState === 0 && !video.paused) {
            console.warn('[LiveSports Startup] Stream never connected after 12s – auto-switching');
            switchToNextLiveServer('timeout');
        }
    }, 12000);
}

function clearStartupWatchdog() {
    if (_streamStartupTimer) {
        clearTimeout(_streamStartupTimer);
        _streamStartupTimer = null;
    }
}

function clearStreamWatchdog() {
    if (_streamWatchdogTimer) {
        clearTimeout(_streamWatchdogTimer);
        _streamWatchdogTimer = null;
    }
    clearStartupWatchdog();
}

// ─── PLYR & IN-PLAYER CINEMA ENGINE ──────────────────────────────────────────
function getCinemaVideoElement() {
    let video = document.getElementById('cinemaVideo');
    if (!video) {
        video = document.querySelector('#videoStage video');
    }
    if (!video && plyrInstance && plyrInstance.media) {
        video = plyrInstance.media;
    }
    if (!video) {
        const stage = document.getElementById('videoStage');
        if (stage) {
            video = document.createElement('video');
            video.id = 'cinemaVideo';
            video.setAttribute('playsinline', '');
            video.setAttribute('crossorigin', 'anonymous');
            const ambient = document.getElementById('playerAmbientGlow');
            if (ambient && ambient.nextSibling) {
                stage.insertBefore(video, ambient.nextSibling);
            } else {
                stage.prepend(video);
            }
            if (typeof initPlyr === 'function') {
                try { initPlyr(); } catch { }
            }
        }
    }
    return video;
}

function setCinemaVideoSource(src, stream, titleText) {
    const video = getCinemaVideoElement();
    if (!video || !src) return;

    if (hlsInstance) {
        try { hlsInstance.destroy(); } catch { }
        hlsInstance = null;
    }

    const isHls = Boolean((src && (src.includes('.m3u8') || src.includes('hls'))) || (stream && stream.format === 'HLS'));

    if (isHls && typeof Hls !== 'undefined' && Hls.isSupported()) {
        const isLiveStream = Boolean((stream && stream.isLive) || (currentPlayingSubjectId && String(currentPlayingSubjectId).startsWith('sport_')));
        try {
            hlsInstance = new Hls(isLiveStream ? {
                enableWorker: true,
                lowLatencyMode: false,
                abrEwmaDefaultEstimate: 800000,
                startFragPrefetch: true,
                backBufferLength: 20,
                maxBufferLength: 35,
                maxMaxBufferLength: 60,
                maxBufferSize: 120 * 1000 * 1000,
                maxBufferHole: 0.5,
                nudgeOffset: 0.3,
                nudgeMaxRetry: 6,
                liveSyncDurationCount: 3,
                liveMaxLatencyDurationCount: 8,
                manifestLoadingTimeOut: 20000,
                manifestLoadingMaxRetry: 3,
                manifestLoadingRetryDelay: 1200,
                levelLoadingTimeOut: 20000,
                fragLoadingTimeOut: 20000,
                fragLoadingMaxRetry: 2,
            } : {
                enableWorker: true,
                lowLatencyMode: false,
                backBufferLength: 90,
                maxBufferLength: 60,
                maxMaxBufferLength: 120,
                maxBufferSize: 60 * 1000 * 1000,
                maxBufferHole: 0.5,
                highBufferWatchdogPeriod: 2,
                nudgeOffset: 0.2,
                nudgeMaxRetry: 5,
                manifestLoadingTimeOut: 30000,
                levelLoadingTimeOut: 30000,
                fragLoadingTimeOut: 45000,
                fragLoadingMaxRetry: 4,
            });
            hlsInstance.loadSource(src);
            hlsInstance.attachMedia(video);
            hlsInstance.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
                // Language versions are separate complete video streams; never expose internal HLS audio tracks as language dubs
            });
            hlsInstance.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, (event, data) => {
                try {
                    const subTracks = (data && data.subtitleTracks) || hlsInstance.subtitleTracks || [];
                    if (!subTracks || !subTracks.length) return;
                    console.log('[WebPlayer] Subtitle tracks detected in stream:', subTracks);
                    const streamSubs = subTracks.map((t, idx) => ({
                        id: `hls_sub_${idx}`,
                        language: t.name || t.lang || `Subtitle ${idx + 1}`,
                        code: t.lang || '',
                        isHls: true,
                        trackIndex: idx,
                        url: `hls://${idx}`
                    }));
                    const existing = new Set((activeCaptionList || []).map(c => c.url));
                    const toAdd = streamSubs.filter(s => !existing.has(s.url));
                    if (toAdd.length > 0) {
                        activeCaptionList = [...toAdd, ...(activeCaptionList || [])];
                        renderSettingsSubsList(activeCaptionList);
                    }
                } catch (e) {
                    console.warn('[WebPlayer] Subtitle tracks error:', e);
                }
            });
            hlsInstance.on(Hls.Events.MANIFEST_PARSED, () => {
                if (plyrInstance) {
                    try { plyrInstance.play().catch(() => { }); } catch { }
                }
            });
            let _hlsFatalRetries = 0;
            hlsInstance.on(Hls.Events.ERROR, (event, data) => {
                if (data.fatal) {
                    _hlsFatalRetries += 1;
                    if (isLiveSportPlayback() && _hlsFatalRetries >= 2) {
                        if ((_testedServersList || []).length > 1 && switchToNextLiveServer('error')) return;
                        if ((_testedServersList || []).length <= 1) {
                            hideBuffering();
                            showToast('This live stream is currently offline or blocked on web. Try another match!', 'warning');
                        }
                    }
                    switch (data.type) {
                        case Hls.ErrorTypes.NETWORK_ERROR:
                            if (_hlsFatalRetries >= 2 && isLiveSportPlayback() && (_testedServersList || []).length > 1) {
                                switchBufferingToFastServer();
                            } else {
                                try { hlsInstance.startLoad(); } catch { }
                            }
                            break;
                        case Hls.ErrorTypes.MEDIA_ERROR:
                            try { hlsInstance.recoverMediaError(); } catch { }
                            break;
                        default:
                            try { hlsInstance.destroy(); } catch { }
                            hlsInstance = null;
                            break;
                    }
                }
            });
            return;
        } catch (e) {
            console.warn('Hls.js initialization error, falling back:', e);
        }
    }

    // Direct MP4 playback via Plyr API & HTML5 video element
    const spinner = document.getElementById('videoBufferingSpinner');
    if (spinner) spinner.style.display = 'flex';

    if (video) {
        if (src.startsWith('/api/proxy')) {
            video.setAttribute('crossorigin', 'anonymous');
        } else {
            video.removeAttribute('crossorigin');
        }
    }

    if (plyrInstance) {
        try {
            // Build track descriptors for Plyr from active caption list
            const trackDescriptors = (activeCaptionList || []).map((c, idx) => ({
                kind: 'captions',
                label: c.language || 'Unknown',
                srclang: c.code || 'en',
                src: `/api/proxy/caption?url=${encodeURIComponent(c.url)}`,
                default: c.url === (currentSelectedCaption || '') || (idx === 0 && !currentSelectedCaption)
            }));

            plyrInstance.source = {
                type: 'video',
                title: titleText || (activeMediaMeta && activeMediaMeta.title) || 'MovieVerse Stream',
                sources: [
                    {
                        src: src,
                        type: isHls ? 'application/x-mpegURL' : 'video/mp4',
                        size: stream ? (stream.quality_value || 1080) : 1080
                    }
                ],
                tracks: trackDescriptors
            };

            // Re-inject tracks manually as Plyr sometimes discards them.
            // CRITICAL: Set mode = 'hidden' NOT 'showing' — Plyr renders captions in its own
            // overlay; 'showing' causes the browser to also render natively, creating duplicates.
            if (trackDescriptors.length > 0 && video) {
                setTimeout(() => {
                    const existingTracks = video.querySelectorAll('track');
                    if (existingTracks.length === 0) {
                        trackDescriptors.forEach(td => {
                            const t = document.createElement('track');
                            t.kind = td.kind;
                            t.label = td.label;
                            t.srclang = td.srclang;
                            t.src = td.src;
                            if (td.default) {
                                t.default = true;
                                t.addEventListener('load', function () { if (this.track) attachSubtitleCueListener(this.track); });
                            } else {
                                t.addEventListener('load', function () { if (this.track) this.track.mode = 'hidden'; });
                            }
                            video.appendChild(t);
                            if (t.track && td.default) attachSubtitleCueListener(t.track);
                        });
                        try { if (plyrInstance) plyrInstance.toggleCaptions(true); } catch { }
                    }
                }, 400);
            }
        } catch (e) {
            console.warn('Plyr source setter warning:', e);
            if (video && video.src !== src) {
                video.src = src;
                try { video.load(); } catch { }
            }
        }
    } else if (video && video.src !== src) {
        video.src = src;
        try { video.load(); } catch { }
    }

    ensurePlaybackStarted(0);
}

// ─── GUARANTEED PLAYBACK ENGINE ─────────────────────────────────────────────
function ensurePlaybackStarted(seekToTime = 0) {
    const video = getCinemaVideoElement();
    if (!video) return;

    let started = false;
    let attempts = 0;

    const doPlay = () => {
        if (started && video && !video.paused) return;
        const currentV = getCinemaVideoElement() || video;
        const target = plyrInstance || currentV;
        if (!target) return;

        try {
            const playPromise = target.play();
            if (playPromise !== undefined && typeof playPromise.then === 'function') {
                playPromise.then(() => {
                    started = true;
                    hideBuffering();
                    if (seekToTime > 0) {
                        try {
                            if (plyrInstance) plyrInstance.currentTime = seekToTime;
                            else currentV.currentTime = seekToTime;
                        } catch { }
                    }
                }).catch(err => {
                    console.warn('[MovieVerse] Play rejected, attempting muted autoplay:', err);
                    if (plyrInstance) {
                        try { plyrInstance.muted = true; } catch { }
                    }
                    if (currentV) {
                        currentV.muted = true;
                        currentV.defaultMuted = true;
                        currentV.setAttribute('muted', '');
                    }
                    try {
                        const mutedPromise = (plyrInstance ? plyrInstance.play() : currentV.play());
                        if (mutedPromise !== undefined && typeof mutedPromise.then === 'function') {
                            mutedPromise.then(() => {
                                started = true;
                                hideBuffering();
                                if (seekToTime > 0) {
                                    try {
                                        if (plyrInstance) plyrInstance.currentTime = seekToTime;
                                        else currentV.currentTime = seekToTime;
                                    } catch { }
                                }
                                showToast('🔇 Audio muted — tap screen to unmute', 'info');
                            }).catch(() => {
                                hideBuffering();
                            });
                        }
                    } catch {
                        hideBuffering();
                    }
                });
            }
        } catch (e) {
            hideBuffering();
            console.warn('[MovieVerse] doPlay error:', e);
        }
    };

    // 1. Immediate attempt
    doPlay();

    // 2. Event-driven attempts on readiness
    const onReady = () => {
        doPlay();
        if (video && !video.paused) cleanup();
    };

    const onPlaying = () => {
        started = true;
        hideBuffering();
        cleanup();
    };

    const cleanup = () => {
        if (video) {
            video.removeEventListener('loadedmetadata', onReady);
            video.removeEventListener('loadeddata', onReady);
            video.removeEventListener('canplay', onReady);
            video.removeEventListener('canplaythrough', onReady);
            video.removeEventListener('playing', onPlaying);
        }
        if (retryTimer) clearInterval(retryTimer);
    };

    video.addEventListener('loadedmetadata', onReady, { once: true });
    video.addEventListener('loadeddata', onReady, { once: true });
    video.addEventListener('canplay', onReady, { once: true });
    video.addEventListener('canplaythrough', onReady, { once: true });
    video.addEventListener('playing', onPlaying, { once: true });

    // 3. Active poller: if video is buffered / ready but paused, trigger play
    const retryTimer = setInterval(() => {
        attempts++;
        if (started || (video && !video.paused) || attempts > 20) {
            cleanup();
            return;
        }
        if (video && (video.readyState >= 2 || (video.buffered && video.buffered.length > 0)) && video.paused) {
            doPlay();
        }
    }, 150);
}

function showBuffering(text = 'Buffering 1080p Stream...') {
    const spinner = document.getElementById('videoBufferingSpinner');
    const txt = document.getElementById('videoBufferingText');
    if (txt) txt.textContent = text;
    if (spinner) spinner.style.display = 'flex';
}

function hideBuffering() {
    const spinner = document.getElementById('videoBufferingSpinner');
    const actions = document.getElementById('videoBufferingActions');
    if (spinner) spinner.style.display = 'none';
    if (actions) actions.style.display = 'none';
}

function switchBufferingToFastServer() {
    hideBuffering();
    if (isLiveSportPlayback()) {
        switchToNextLiveServer('stall');
        return;
    }
    const servers = (activeFallbackServers && activeFallbackServers.length > 0)
        ? activeFallbackServers
        : (_testedServersList || []).filter(s => s.id !== currentSelectedServer);
    if (servers.length > 0) {
        const curIdx = (_testedServersList || []).findIndex(s => s.id === currentSelectedServer);
        const nextDirect = (curIdx >= 0 && curIdx + 1 < (_testedServersList || []).length) ? _testedServersList[curIdx + 1] : null;
        const target = nextDirect || servers.find(s => s.id === 'autoembed') || servers.find(s => s.id === 'multiembed') || servers[0];
        currentSelectedServer = target.id;
        showToast(`Switching to ${target.name} for instant playback…`, 'info');
        changePlayerServer(target.id);
    } else {
        showToast('Finding high-speed mirrors…', 'info');
        triggerAutoStreamFallback('stall');
    }
}

function initPlyr() {
    const video = getCinemaVideoElement();
    if (!video || typeof Plyr === 'undefined') return;

    if (plyrInstance) {
        try { plyrInstance.destroy(); } catch { }
        plyrInstance = null;
    }

    plyrInstance = new Plyr(video, {
        controls: [
            'play-large', 'play', 'rewind', 'fast-forward', 'progress',
            'current-time', 'duration', 'mute', 'volume', 'captions',
            'settings', 'pip', 'airplay', 'fullscreen'
        ],
        captions: { active: true, update: true },
        seekTime: 10,
        settings: ['captions', 'speed'],
        speed: { selected: 1, options: [0.5, 0.75, 1, 1.25, 1.5, 2] },
        tooltips: { controls: true, seek: true },
        keyboard: { focused: true, global: true },
        fullscreen: {
            enabled: true,
            fallback: true,
            iosNative: false,
            container: '#videoStage'
        }
    });

    // Fullscreen state listeners (both browser and Plyr events)
    document.addEventListener('fullscreenchange', handleFullscreenStateChange);
    document.addEventListener('webkitfullscreenchange', handleFullscreenStateChange);
    plyrInstance.on('enterfullscreen', handleFullscreenStateChange);
    plyrInstance.on('exitfullscreen', handleFullscreenStateChange);

    // Auto-hide in-player HUD on inactivity during playback
    plyrInstance.on('play', resetInPlayerHudTimer);
    plyrInstance.on('pause', resetInPlayerHudTimer);

    // Keyboard shortcuts for cinema player
    window.addEventListener('keydown', (e) => {
        const modal = document.getElementById('playerModal');
        if (!modal || !modal.classList.contains('active')) return;
        const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
        if (e.key === 'f' || e.key === 'F') {
            e.preventDefault();
            toggleCinemaFullscreen();
        } else if (e.key === 'Escape') {
            closeAllInPlayerMenus();
        }
    });

    video.addEventListener('loadstart', () => { showBuffering('Connecting to 1080p Stream...'); startStartupWatchdog(); });
    video.addEventListener('waiting', () => {
        if (!video.paused && video.readyState < 3) {
            showBuffering('Buffering 1080p Stream...');
            if (currentSelectedServer === 'direct' || isLiveSportPlayback()) startStreamWatchdog(isLiveSportPlayback() ? 20000 : 60000);
        }
    });
    video.addEventListener('seeking', () => {
        const isLiveSport = Boolean(currentPlayingSubjectId && String(currentPlayingSubjectId).startsWith('sport_'));
        if (!isLiveSport && (_lastObservedTime || 0) > 1 && Math.abs((video.currentTime || 0) - (_lastObservedTime || 0)) > 1.5) {
            showBuffering('Seeking...');
        }
    });
    video.addEventListener('seeked', hideBuffering);
    video.addEventListener('playing', () => { hideBuffering(); clearStartupWatchdog(); clearStreamWatchdog(); });
    video.addEventListener('canplay', () => { hideBuffering(); clearStartupWatchdog(); });
    video.addEventListener('canplaythrough', () => { hideBuffering(); clearStartupWatchdog(); });
    video.addEventListener('loadeddata', () => { hideBuffering(); updateUnifiedPlayerTimeline(); });
    video.addEventListener('loadedmetadata', () => { hideBuffering(); updateUnifiedPlayerTimeline(); });
    video.addEventListener('progress', () => {
        updateUnifiedPlayerTimeline();
    });
    video.addEventListener('pause', hideBuffering);

    plyrInstance.on('playing', () => { hideBuffering(); clearStartupWatchdog(); clearStreamWatchdog(); });
    plyrInstance.on('pause', hideBuffering);
    plyrInstance.on('waiting', () => {
        const vid = getCinemaVideoElement();
        if (vid && !vid.paused && vid.readyState < 3) {
            showBuffering('Buffering 1080p Stream...');
        }
    });
    plyrInstance.on('seeking', () => {
        const vid = getCinemaVideoElement();
        const isLiveSport = Boolean(currentPlayingSubjectId && String(currentPlayingSubjectId).startsWith('sport_'));
        if (!isLiveSport && vid && (_lastObservedTime || 0) > 1 && Math.abs((vid.currentTime || 0) - (_lastObservedTime || 0)) > 1.5) {
            showBuffering('Seeking...');
        }
    });
    plyrInstance.on('seeked', hideBuffering);

    plyrInstance.on('timeupdate', () => {
        hideBuffering();
        // ── FIX: Always update the custom progress bar via Plyr's own timeupdate ──
        updateUnifiedPlayerTimeline();
        if (!currentPlayingSubjectId || plyrInstance.currentTime < 5) return;
        // Save progress every 5 seconds for pinpoint resume accuracy
        if (!plyrInstance._lastSave || Date.now() - plyrInstance._lastSave > 5000) {
            plyrInstance._lastSave = Date.now();
            saveContinueWatching();
        }
    });

    plyrInstance.on('loadedmetadata', updateUnifiedPlayerTimeline);
    plyrInstance.on('progress', updateUnifiedPlayerTimeline);

    plyrInstance.on('ended', () => {
        if (currentEpisode > 0) {
            startNextEpisodeCountdown();
        }
    });

    plyrInstance.on('error', (e) => {
        hideBuffering();
        console.warn('Plyr stream error event:', e);
    });

    window._clearStreamWatchdog = () => clearStreamWatchdog();
    window._startStreamWatchdog = (ms) => startStreamWatchdog(ms || 30000);
    window._failedStreamUrls = new Set();
    window._resetFallbackFlag = () => { window._failedStreamUrls = new Set(); };

    window.triggerAutoStreamFallback = async function (reason = 'error') {
        const modal = document.getElementById('playerModal');
        if (!modal || !modal.classList.contains('active')) return;
        if (isLiveSportPlayback()) {
            switchToNextLiveServer(reason);
            return;
        }
        if (!window._failedStreamUrls) window._failedStreamUrls = new Set();
        if (currentPlayingStream && currentPlayingStream.url) {
            window._failedStreamUrls.add(currentPlayingStream.url);
        }

        // S1 Direct fallback: try next untried MP4 resolution (never loop back to failed URLs)
        const playableStreams = (activeStreamList || []).filter(
            s => s && s.format !== 'DASH' && !s.url.includes('.mpd') && !window._failedStreamUrls.has(s.url)
        );
        if (playableStreams.length > 0) {
            const altStream = playableStreams[0];
            showToast(`S1 Direct: Switching to ${altStream.quality || 'Alt'} quality…`, 'info');
            setTimeout(() => changePlayerQuality(encodeURIComponent(JSON.stringify(altStream))), 350);
            return;
        }

        // All Tier-1 URLs failed — try Tier-2 Cloud P2P fallback before giving up
        if (!window._triedTier2Fallback) {
            window._triedTier2Fallback = true;
            try {
                const t2Data = await fetch(`/api/stream/${currentPlayingSubjectId}?se=${currentSeason}&ep=${currentEpisode}&prefer_tier2=1&_bust=${Date.now()}`).then(r => r.json());
                const t2Streams = (t2Data.streams || []).filter(s => s && s.format !== 'DASH' && !s.url.includes('.mpd') && !window._failedStreamUrls.has(s.url));
                if (t2Streams.length > 0) {
                    activeStreamList = t2Data.streams;
                    playInCinemaModal(encodeURIComponent(JSON.stringify(t2Streams[0])));
                    showToast('Switched to Cloud P2P HD backup.', 'success');
                    return;
                }
            } catch { }
        }
        showToast('Stream buffer interrupted. Reload to continue.', 'warning');
    };

    video.addEventListener('error', () => {
        if (isLiveSportPlayback()) {
            switchToNextLiveServer('error');
            return;
        }
        if (hlsInstance) {
            return;
        }
        if (currentSelectedServer === 'direct' && currentPlayingStream) {
            const proxyUrl = getProxyStreamUrl(currentPlayingStream);
            if (video.src !== proxyUrl) {
                console.log('[MovieVerse] Direct CDN error, switching to proxy stream');
                video.src = proxyUrl;
                video.load();
                video.play().catch(() => { });
                return;
            }
        }
        window.triggerAutoStreamFallback('error');
    });

    video.addEventListener('waiting', () => {
        // 60-second gentle watchdog — only fires if stalled for 60s WITH 10s of prior playback
        if (currentSelectedServer === 'direct') startStreamWatchdog(60000);
    });

    video.addEventListener('stalled', () => {
        if (currentSelectedServer === 'direct') startStreamWatchdog(60000);
    });

    video.addEventListener('playing', () => {
        clearStreamWatchdog();
        clearStartupWatchdog();
    });

    video.addEventListener('timeupdate', () => {
        if (video.currentTime > 0.5) { clearStreamWatchdog(); clearStartupWatchdog(); }
        updateSubtitlesFromVideoTime();
    });
    video.addEventListener('seeked', updateSubtitlesFromVideoTime);

    if (plyrInstance) {
        plyrInstance.on('error', () => window.triggerAutoStreamFallback('plyr_error'));
        plyrInstance.on('playing', () => clearStreamWatchdog());
    }

    // Video Stage Double Click & Mobile Touch Double-Tap for 10s Seek (Netflix style)
    const stage = document.getElementById('videoStage');
    if (stage) {
        stage.addEventListener('dblclick', (e) => {
            if (isScreenLocked) return;
            // Ignore double-clicks on any player control buttons, sliders, menus, or overlays
            if (e.target && (
                e.target.closest('.cinema-player-controls') ||
                e.target.closest('button') ||
                e.target.closest('input') ||
                e.target.closest('.in-player-top-bar') ||
                e.target.closest('.player-settings-menu') ||
                e.target.closest('.in-player-server-dropdown') ||
                e.target.closest('.video-buffering-spinner')
            )) {
                return;
            }
            const rect = stage.getBoundingClientRect();
            const clickX = e.clientX - rect.left;
            const width = rect.width;
            if (clickX < width * 0.42) {
                if (plyrInstance) plyrInstance.rewind(10);
                triggerSeekRipple('left');
            } else if (clickX > width * 0.58) {
                if (plyrInstance) plyrInstance.forward(10);
                triggerSeekRipple('right');
            }
        });

        // Mobile touch double-tap handler
        let lastTouchTapTime = 0;
        let lastTouchTapX = 0;
        stage.addEventListener('touchend', (e) => {
            if (isScreenLocked) return;
            if (e.target && (
                e.target.closest('.cinema-player-controls') ||
                e.target.closest('button') ||
                e.target.closest('input') ||
                e.target.closest('.in-player-top-bar') ||
                e.target.closest('.player-settings-menu') ||
                e.target.closest('.in-player-server-dropdown') ||
                e.target.closest('.video-buffering-spinner')
            )) {
                return;
            }
            const now = Date.now();
            const touch = e.changedTouches && e.changedTouches[0];
            if (!touch) return;
            const rect = stage.getBoundingClientRect();
            const clickX = touch.clientX - rect.left;
            const timeDiff = now - lastTouchTapTime;
            const distDiff = Math.abs(clickX - lastTouchTapX);

            if (timeDiff > 40 && timeDiff < 320 && distDiff < 60) {
                // Detected rapid double tap on mobile screen!
                const width = rect.width;
                if (clickX < width * 0.45) {
                    if (plyrInstance) plyrInstance.rewind(10);
                    triggerSeekRipple('left');
                } else if (clickX > width * 0.55) {
                    if (plyrInstance) plyrInstance.forward(10);
                    triggerSeekRipple('right');
                }
                lastTouchTapTime = 0;
            } else {
                lastTouchTapTime = now;
                lastTouchTapX = clickX;
            }
        }, { passive: true });
    }
}

let isScreenLocked = false;
function toggleScreenLock() {
    isScreenLocked = !isScreenLocked;
    const stage = document.getElementById('videoStage');
    const icon = document.getElementById('screenLockIcon');
    if (stage) stage.classList.toggle('screen-locked', isScreenLocked);
    if (icon) icon.textContent = isScreenLocked ? '🔒' : '🔓';
    showToast(isScreenLocked ? 'Screen Locked (Controls hidden)' : 'Screen Unlocked', 'info');
}

// ─── IN-PLAYER FULLSCREEN & HUD CONTROLLER ────────────────────────────────────
function toggleCinemaFullscreen() {
    const stage = document.getElementById('videoStage');
    if (!stage) return;
    const isFs = Boolean(
        document.fullscreenElement ||
        document.webkitFullscreenElement ||
        stage.classList.contains('is-fullscreen') ||
        (plyrInstance && plyrInstance.fullscreen && plyrInstance.fullscreen.active)
    );

    if (!isFs) {
        // Lock screen orientation to landscape horizontally on mobile devices
        try {
            if (screen.orientation && screen.orientation.lock) {
                screen.orientation.lock('landscape').catch(() => {
                    screen.orientation.lock('landscape-primary').catch(() => { });
                });
            }
        } catch { }

        const video = getCinemaVideoElement();
        // On iOS Safari / mobile WebKit, invoke native video enterFullscreen if available
        if (video && video.webkitEnterFullscreen && !stage.classList.contains('is-iframe-mode')) {
            try { video.webkitEnterFullscreen(); } catch { }
        }

        const req = stage.requestFullscreen || stage.webkitRequestFullscreen || stage.msRequestFullscreen;
        if (req) {
            req.call(stage).then(() => {
                stage.classList.add('is-fullscreen');
                handleFullscreenStateChange();
            }).catch(() => {
                stage.classList.add('is-fullscreen');
                handleFullscreenStateChange();
                if (plyrInstance && plyrInstance.fullscreen && !plyrInstance.fullscreen.active) {
                    try { plyrInstance.fullscreen.enter(); } catch { }
                }
            });
        } else {
            stage.classList.add('is-fullscreen');
            handleFullscreenStateChange();
        }
    } else {
        try {
            if (screen.orientation && screen.orientation.unlock) {
                screen.orientation.unlock();
            }
        } catch { }

        const exit = document.exitFullscreen || document.webkitExitFullscreen || document.msExitFullscreen;
        if (exit && (document.fullscreenElement || document.webkitFullscreenElement)) {
            exit.call(document).catch(() => { });
        }
        if (plyrInstance && plyrInstance.fullscreen && plyrInstance.fullscreen.active) {
            try { plyrInstance.fullscreen.exit(); } catch { }
        }
        stage.classList.remove('is-fullscreen');
        handleFullscreenStateChange();
    }
}

function handleFullscreenStateChange() {
    const isFs = Boolean(document.fullscreenElement || document.webkitFullscreenElement || (plyrInstance && plyrInstance.fullscreen && plyrInstance.fullscreen.active));
    const stage = document.getElementById('videoStage');
    const fsIcon = document.getElementById('inPlayerFullscreenIcon');
    const modal = document.getElementById('playerModal');

    if (stage) stage.classList.toggle('is-fullscreen', isFs);
    if (modal) modal.classList.toggle('stage-fullscreen', isFs);
    if (fsIcon) fsIcon.textContent = isFs ? '⤓' : '⤢';

    // Auto rotate to horizontal landscape orientation when entering fullscreen
    if (isFs) {
        try {
            if (screen.orientation && screen.orientation.lock) {
                screen.orientation.lock('landscape').catch(() => {
                    screen.orientation.lock('landscape-primary').catch(() => { });
                });
            }
        } catch { }
    } else {
        try {
            if (screen.orientation && screen.orientation.unlock) {
                screen.orientation.unlock();
            }
        } catch { }
    }

    resetInPlayerHudTimer();
}

function handleInPlayerBack() {
    if (document.fullscreenElement || document.webkitFullscreenElement || (plyrInstance && plyrInstance.fullscreen && plyrInstance.fullscreen.active)) {
        toggleCinemaFullscreen();
    } else {
        closePlayerModal();
    }
}

// In-Player Popover Menus
function closeAllInPlayerMenus() {
    document.querySelectorAll('.in-player-popover').forEach(el => el.classList.remove('open'));
}

function toggleInPlayerMenu(type, event) {
    if (event) event.stopPropagation();
    const idMap = {
        audio: 'inPlayerAudioMenu',
        quality: 'inPlayerQualityMenu',
        subs: 'inPlayerSubMenu',
        server: 'inPlayerServerMenu',
        speed: 'inPlayerSpeedMenu',
    };
    const targetId = idMap[type];
    const target = document.getElementById(targetId);
    if (!target) return;
    const isOpen = target.classList.contains('open');
    closeAllInPlayerMenus();
    if (!isOpen) {
        target.classList.add('open');
    }
}

document.addEventListener('click', (e) => {
    if (!e.target.closest('.in-player-dropdown-wrap')) {
        closeAllInPlayerMenus();
    }
    // Close the in-player server badge dropdown if clicked outside it
    if (!e.target.closest('.in-player-server-wrap')) {
        const dd = document.getElementById('inPlayerServerDropdown');
        if (dd) dd.style.display = 'none';
    }
});

// ─── IN-PLAYER SERVER BADGE DROPDOWN ─────────────────────────────────────────
function toggleInPlayerServerDropdown(event) {
    if (event) event.stopPropagation();
    const dd = document.getElementById('inPlayerServerDropdown');
    if (!dd) return;
    const isOpen = dd.style.display !== 'none';
    if (isOpen) {
        dd.style.display = 'none';
        return;
    }
    renderInPlayerServerDropdown();
    dd.style.display = 'flex';
}

function renderInPlayerServerDropdown() {
    const dd = document.getElementById('inPlayerServerDropdown');
    if (!dd) return;

    const servers = (Array.isArray(_testedServersList) && _testedServersList.length > 0)
        ? _testedServersList
        : [{ id: 'direct', name: '⚡ S1 Direct', status: 'healthy', type: 'direct' }];
    const activeId = currentSelectedServer || 'direct';

    dd.innerHTML = servers.map(s => {
        const isAct = s.id === activeId;
        const dotColor = s.status === 'down' ? '#ef4444' : (s.status === 'slow' ? '#f59e0b' : '#22c55e');
        const safeLabel = escapeHtml(s.name || s.id);
        const safeId = escapeHtml(s.id);
        return `<button class="server-opt-btn ${isAct ? 'active' : ''}" onclick="toggleInPlayerServerDropdown(null); changePlayerServer('${safeId}')"><span style="color:${dotColor};font-size:10px;">●</span> ${safeLabel}${isAct ? ' ✓' : ''}</button>`;
    }).join('');
}

function selectInPlayerAudio(dubId, dubName) {
    closeAllInPlayerMenus();
    const audioSelect = document.getElementById('playerAudioSelect');
    if (audioSelect) {
        try { audioSelect.value = dubId; } catch { }
    }
    changePlayerAudioDub(dubId);
}

function selectInPlayerQuality(encodedStream, qualityLabel) {
    closeAllInPlayerMenus();
    const qualitySelect = document.getElementById('playerQualitySelect');
    if (qualitySelect) {
        try { qualitySelect.value = encodedStream; } catch { }
    }
    changePlayerQuality(encodedStream);
    safeText('inPlayerCurrentQualityText', `Quality: ${qualityLabel}`);
    safeText('inPlayerQualityBadge', qualityLabel);
}

function selectInPlayerSub(subUrl, langLabel) {
    closeAllInPlayerMenus();
    const capSelect = document.getElementById('playerCaptionSelect');
    if (capSelect) {
        capSelect.value = subUrl;
    }
    changePlayerSubtitle(subUrl);
    safeText('inPlayerCurrentSubText', `Subtitles: ${langLabel}`);
    refreshInPlayerSubMenu(subUrl);
}

function selectInPlayerServer(serverId, srvName) {
    closeAllInPlayerMenus();
    const srvSelect = document.getElementById('playerServerSelect');
    if (srvSelect) {
        srvSelect.value = serverId;
        changePlayerServer(serverId);
    }
    safeText('inPlayerCurrentServerText', `Server: ${srvName}`);
}

function selectInPlayerSpeed(speed, event) {
    if (event) event.stopPropagation();
    closeAllInPlayerMenus();
    const speedSelect = document.getElementById('playerSpeedSelect');
    if (speedSelect) {
        speedSelect.value = String(speed);
        changePlayerSpeed(speed);
    }
    if (plyrInstance) plyrInstance.speed = speed;
    safeText('inPlayerCurrentSpeedText', `${speed}x`);
    document.querySelectorAll('#inPlayerSpeedMenu .popover-item').forEach(btn => {
        btn.classList.toggle('active', btn.textContent.startsWith(String(speed)));
    });
}

// In-Player HUD Inactivity Auto-Hide
let inPlayerHudTimer = null;
function resetInPlayerHudTimer() {
    const stage = document.getElementById('videoStage');
    if (!stage) return;
    stage.classList.remove('hud-hidden');
    stage.classList.remove('hide-cursor');
    clearTimeout(inPlayerHudTimer);

    const hasOpenMenu = Boolean(document.querySelector('.in-player-popover.open'));
    if (!hasOpenMenu && plyrInstance && plyrInstance.playing && !isScreenLocked) {
        inPlayerHudTimer = setTimeout(() => {
            stage.classList.add('hud-hidden');
            stage.classList.add('hide-cursor');
        }, 2600);
    }
}

document.addEventListener('DOMContentLoaded', () => {
    const stage = document.getElementById('videoStage');
    if (stage) {
        stage.addEventListener('mousemove', resetInPlayerHudTimer);
        stage.addEventListener('touchstart', resetInPlayerHudTimer, { passive: true });
    }
});

// ─── AUDIO DIALOGUE BOOSTER (Prime Video style) ──────────────────────────────
let audioCtx = null;
let audioGainNode = null;
let isAudioBoosted = false;

function toggleAudioBoost() {
    const video = getCinemaVideoElement();
    if (!video) return;

    try {
        if (!audioCtx) {
            const AudioContext = window.AudioContext || window.webkitAudioContext;
            audioCtx = new AudioContext();
            const source = audioCtx.createMediaElementSource(video);
            audioGainNode = audioCtx.createGain();
            source.connect(audioGainNode);
            audioGainNode.connect(audioCtx.destination);
        }

        if (audioCtx.state === 'suspended') {
            audioCtx.resume();
        }

        isAudioBoosted = !isAudioBoosted;
        if (audioGainNode) {
            audioGainNode.gain.value = isAudioBoosted ? 1.6 : 1.0;
        }

        const btn = document.getElementById('audioBoostBtn');
        const text = document.getElementById('audioBoostText');
        if (btn) btn.classList.toggle('boost-active', isAudioBoosted);
        if (text) text.textContent = isAudioBoosted ? 'Boost (160% ON)' : 'Boost (150%)';
        showToast(isAudioBoosted ? '🔊 Dialogue Audio Boosted (160%)' : 'Audio returned to normal', 'info');
    } catch (e) {
        showToast('Audio Boost not supported on this browser/stream', 'warning');
    }
}

// ─── SUBTITLE SYNC OFFSET ADJUSTMENT (Stremio style) ─────────────────────────
let currentSubtitleSyncOffset = 0;

function adjustSubtitleSync(delta) {
    currentSubtitleSyncOffset += delta;
    currentSubtitleSyncOffset = Math.max(-5, Math.min(5, Math.round(currentSubtitleSyncOffset * 10) / 10));
    const label = document.getElementById('subSyncLabel');
    if (label) {
        label.textContent = (currentSubtitleSyncOffset >= 0 ? '+' : '') + currentSubtitleSyncOffset.toFixed(1) + 's';
    }

    const video = getCinemaVideoElement();
    if (video && video.textTracks) {
        for (let i = 0; i < video.textTracks.length; i++) {
            const track = video.textTracks[i];
            if (track.cues) {
                for (let j = 0; j < track.cues.length; j++) {
                    const cue = track.cues[j];
                    if (cue._origStart === undefined) {
                        cue._origStart = cue.startTime;
                        cue._origEnd = cue.endTime;
                    }
                    cue.startTime = Math.max(0, cue._origStart + currentSubtitleSyncOffset);
                    cue.endTime = Math.max(0, cue._origEnd + currentSubtitleSyncOffset);
                }
            }
        }
    }
    showToast(`Subtitle sync: ${(currentSubtitleSyncOffset >= 0 ? '+' : '') + currentSubtitleSyncOffset.toFixed(1)}s`);
}

// ─── SMART RESUME PROMPT (Prime Video style) ─────────────────────────────────
let pendingResumeTimestamp = 0;
let resumePromptTimer = null;

function confirmResumePlayback() {
    const prompt = document.getElementById('resumePromptBox');
    if (prompt) prompt.style.display = 'none';
    clearTimeout(resumePromptTimer);
    if (pendingResumeTimestamp > 0 && plyrInstance) {
        plyrInstance.currentTime = pendingResumeTimestamp;
        plyrInstance.play().catch(() => { });
        showToast(`Resumed at ${formatTime(pendingResumeTimestamp)}`);
    }
}

function dismissResumePlayback() {
    const prompt = document.getElementById('resumePromptBox');
    if (prompt) prompt.style.display = 'none';
    clearTimeout(resumePromptTimer);
    pendingResumeTimestamp = 0;
    if (plyrInstance) {
        plyrInstance.currentTime = 0;
        plyrInstance.play().catch(() => { });
    }
}

// ─── IN-PLAYER EPISODES DRAWER ───────────────────────────────────────────────
function togglePlayerEpisodesDrawer() {
    const drawer = document.getElementById('playerEpisodesDrawer');
    if (!drawer) return;
    const isVisible = drawer.style.display !== 'none';
    if (isVisible) {
        drawer.style.display = 'none';
    } else {
        drawer.style.display = 'block';
        renderPlayerDrawerEpisodes();
    }
}

// Cached drawer episode data to avoid repeated fetches
let _drawerEpisodeData = null;

async function renderPlayerDrawerEpisodes() {
    const seasonTabs = document.getElementById('playerDrawerSeasonTabs');
    const episodesGrid = document.getElementById('playerDrawerEpisodesGrid');
    if (!currentPlayingSubjectId || !episodesGrid) return;

    episodesGrid.innerHTML = '<div style="color:var(--text-muted);padding:14px;font-size:0.9rem;">Loading episodes…</div>';

    try {
        let seasons = [];
        if (_drawerEpisodeData && _drawerEpisodeData.subject_id === currentPlayingSubjectId && _drawerEpisodeData.seasons.length > 0) {
            seasons = _drawerEpisodeData.seasons;
        } else if (activeMediaMeta && activeMediaMeta.seasons && activeMediaMeta.seasons.length > 0) {
            seasons = activeMediaMeta.seasons;
            _drawerEpisodeData = { subject_id: currentPlayingSubjectId, seasons };
        } else {
            const res = await fetch(`/episodes/${currentPlayingSubjectId}`);
            const data = await res.json();
            seasons = data.seasons || [];
            _drawerEpisodeData = { subject_id: currentPlayingSubjectId, seasons };
            if (activeMediaMeta && (!activeMediaMeta.seasons || !activeMediaMeta.seasons.length)) {
                activeMediaMeta.seasons = seasons;
            }
        }

        if (!seasons || !seasons.length) {
            episodesGrid.innerHTML = '<div style="color:var(--text-muted);padding:14px;font-size:0.9rem;">No episodes available.</div>';
            return;
        }

        const curSeNum = Number(currentSeason || 1);
        const activeSe = seasons.find(s => Number(s.season ?? s.season_number ?? 1) === curSeNum) || seasons[0];
        const activeSeNum = Number(activeSe.season ?? activeSe.season_number ?? 1);

        if (seasonTabs) {
            seasonTabs.innerHTML = seasons.map(s => {
                const sNum = Number(s.season ?? s.season_number ?? 1);
                return `
                    <button class="filter-pill ${sNum === activeSeNum ? 'active' : ''}" onclick="switchPlayerDrawerSeason(${sNum})">
                        Season ${sNum}
                    </button>
                `;
            }).join('');
        }

        renderDrawerGridForSeason(activeSe);
    } catch (err) {
        if (episodesGrid) episodesGrid.innerHTML = '<div style="color:var(--rose);padding:14px;font-size:0.9rem;">Failed to load episodes.</div>';
    }
}

function renderDrawerGridForSeason(seasonObj) {
    const episodesGrid = document.getElementById('playerDrawerEpisodesGrid');
    if (!episodesGrid || !seasonObj) return;

    const seNum = Number(seasonObj.season ?? seasonObj.season_number ?? 1);
    let eps = seasonObj.episodes || [];
    if (!eps.length && seasonObj.episode_count) {
        eps = [];
        for (let i = 1; i <= seasonObj.episode_count; i++) {
            eps.push({ season: seNum, episode: i, title: `Episode ${i}` });
        }
    }

    const curSeNum = Number(currentSeason || 1);
    const curEpNum = Number(currentEpisode || 1);

    episodesGrid.innerHTML = eps.map(e => {
        const epNum = Number(e.episode);
        const isPlaying = (seNum === curSeNum && epNum === curEpNum);
        return `
            <button class="episode-btn ${isPlaying ? 'active' : ''}" onclick="selectDrawerEpisode(${seNum}, ${epNum})">
                <span class="ep-num">EP ${epNum}</span>
                <span class="ep-res-badge">${isPlaying ? '▶' : '•'}</span>
            </button>
        `;
    }).join('');
}

function switchPlayerDrawerSeason(seasonNum) {
    const sNum = Number(seasonNum);
    document.querySelectorAll('#playerDrawerSeasonTabs .filter-pill').forEach(btn => {
        btn.classList.toggle('active', btn.textContent.trim() === `Season ${sNum}`);
    });
    const seasons = (_drawerEpisodeData && _drawerEpisodeData.seasons) || (activeMediaMeta && activeMediaMeta.seasons) || [];
    const targetSe = seasons.find(s => Number(s.season ?? s.season_number ?? 1) === sNum);
    if (targetSe) {
        renderDrawerGridForSeason(targetSe);
    }
}

function selectDrawerEpisode(seasonNum, episodeNum) {
    const drawer = document.getElementById('playerEpisodesDrawer');
    if (drawer) drawer.style.display = 'none';
    currentSeason = Number(seasonNum);
    currentEpisode = Number(episodeNum);
    playDetailEpisode(currentPlayingSubjectId, currentSeason, currentEpisode);
}

function triggerSeekRipple(direction) {
    const el = document.getElementById(direction === 'left' ? 'seekRippleLeft' : 'seekRippleRight');
    if (!el) return;
    el.classList.remove('active');
    void el.offsetWidth;
    el.classList.add('active');
    setTimeout(() => el.classList.remove('active'), 600);
}

function startNextEpisodeCountdown() {
    if (currentEpisode <= 0) return;
    const box = document.getElementById('nextEpCountdownBox');
    const secEl = document.getElementById('nextEpSec');
    if (!box || !secEl) return;
    clearInterval(nextEpTimer);
    nextEpSecondsLeft = 5;
    secEl.textContent = '5';
    box.style.display = 'block';

    nextEpTimer = setInterval(() => {
        nextEpSecondsLeft--;
        secEl.textContent = String(nextEpSecondsLeft);
        if (nextEpSecondsLeft <= 0) {
            clearInterval(nextEpTimer);
            box.style.display = 'none';
            playNextEpisode();
        }
    }, 1000);
}

function cancelNextEpisodeAutoplay() {
    clearInterval(nextEpTimer);
    const box = document.getElementById('nextEpCountdownBox');
    if (box) box.style.display = 'none';
    showToast('Next episode autoplay cancelled');
}

function playNextEpisodeImmediately() {
    clearInterval(nextEpTimer);
    const box = document.getElementById('nextEpCountdownBox');
    if (box) box.style.display = 'none';
    playNextEpisode();
}

// ─── STREAM URL RESOLUTION ────────────────────────────────────────────────────
// Tracks whether direct CDN worked for the current session.
let _directStreamWorked = false;
let _directStreamFailed = false;
let _streamRefreshInProgress = false;

function getProxyStreamUrl(stream) {
    if (!stream || !stream.url) return '';
    // Local torrent-bridge streams already support native Range streaming from our origin — never double-proxy
    if (stream.url.includes('/api/torrent/stream/') || stream.url.startsWith('/api/')) {
        return stream.url;
    }
    const sidParam = currentPlayingSubjectId ? `&subject_id=${encodeURIComponent(currentPlayingSubjectId)}` : '';
    // Always use movie-box.co as Referer — the hakunaymatata CDN whitelists it
    const ref = 'https://movie-box.co/';
    return `/api/proxy/stream?url=${encodeURIComponent(stream.url)}&referer=${encodeURIComponent(ref)}${sidParam}`;
}

function getEffectiveStreamUrl(stream) {
    if (!stream || !stream.url) return '';
    // Always use proxy — direct CDN is handled via tryDirectThenProxy
    return getProxyStreamUrl(stream);
}

/**
 * Re-resolves fresh signed stream URLs client-side, bypassing stale VPS cache.
 * Called when proxy returns 429/502 (expired signed URLs) or video stalls.
 */
async function _resolveAndReplayFreshStream(seekToTime = 0) {
    if (_streamRefreshInProgress) return;
    _streamRefreshInProgress = true;
    showBuffering('Refreshing stream links…');
    try {
        const sid = currentPlayingSubjectId;
        const se = currentSeason || 0;
        const ep = currentEpisode || 0;
        const dPath = (activeMediaMeta && activeMediaMeta.detail_path) ? activeMediaMeta.detail_path : '';

        // Bust the server-side cache so fresh signed URLs are returned
        const bustUrl = `/api/stream/${sid}?se=${se}&ep=${ep}${dPath ? '&detail_path=' + encodeURIComponent(dPath) : ''}&_bust=${Date.now()}`;
        const freshData = await fetch(bustUrl).then(r => r.json()).catch(() => null);
        const rawFresh = (freshData && freshData.streams) ? freshData.streams.filter(s => !isNoticeStream(s)) : [];

        if (rawFresh.length > 0) {
            activeStreamList = rawFresh;
            const playable = rawFresh.filter(s => s.format !== 'DASH' && !s.url.includes('.mpd'));
            const best = playable.find(s => (s.quality === '1080p' || s.quality === '720p') && (!s.codec || s.codec.toLowerCase().includes('h264')))
                || playable.find(s => s.quality === '1080p')
                || playable.find(s => s.quality === '720p')
                || (playable.length > 0 ? playable[0] : rawFresh[0]);
            currentPlayingStream = best;
            const proxyUrl = getProxyStreamUrl(best);
            console.log('[MovieVerse] Fresh stream resolved via server cache-bust:', best.quality, best.url.slice(0, 60));
            setCinemaVideoSource(proxyUrl, best, activeMediaMeta?.title);
            ensurePlaybackStarted(seekToTime);
            _doSeekAfterPlay(seekToTime);
            hideBuffering();
            showToast('Stream refreshed ✓', 'success');
            return;
        }

        // Fallback: resolve fresh URLs directly from CDN via browser (no VPS)
        const clientStreams = await clientResolveDirectStreams(sid, se, ep, dPath);
        if (clientStreams && clientStreams.length > 0) {
            activeStreamList = clientStreams;
            const best = clientStreams[0];
            currentPlayingStream = best;
            const proxyUrl = getProxyStreamUrl(best);
            console.log('[MovieVerse] Fresh stream resolved via client:', best.quality, best.url.slice(0, 60));
            setCinemaVideoSource(proxyUrl, best, activeMediaMeta?.title);
            ensurePlaybackStarted(seekToTime);
            _doSeekAfterPlay(seekToTime);
            hideBuffering();
            showToast('Stream refreshed ✓', 'success');
            return;
        }

        // All resolution attempts failed — show buffering action buttons
        hideBuffering();
        const actions = document.getElementById('videoBufferingActions');
        if (actions) actions.style.display = 'flex';
        showToast('Stream refresh failed — try a backup server', 'warning');
    } catch (err) {
        console.warn('[MovieVerse] Stream refresh error:', err);
        hideBuffering();
    } finally {
        _streamRefreshInProgress = false;
    }
}

/**
 * Tries to play stream via VPS proxy (required for hakunaymatata CDN Referer spoofing).
 * On proxy error or 10s stall with no progress, re-resolves fresh signed URLs automatically.
 */
async function tryDirectThenProxy(stream, titleText, seekToTime = 0) {
    if (!stream || !stream.url) return;

    const directUrl = stream.url;
    const proxyUrl = getProxyStreamUrl(stream);
    const video = getCinemaVideoElement();

    // hakunaymatata CDN requires a whitelisted Referer (movie-box.co)
    // The browser <video> element sends the page URL as Referer, which is NOT whitelisted.
    // So we ALWAYS go through the VPS proxy for hakunaymatata streams.
    // If the proxy fails (expired token → 429), _resolveAndReplayFreshStream fetches new signed URLs.
    if (directUrl.includes('hakunaymatata.com')) {
        console.log('[MovieVerse] Routing via proxy (hakunaymatata/CDN requires Referer spoofing)');
        setCinemaVideoSource(proxyUrl, stream, titleText);

        // Install stall detector: only refresh if truly stalled with 0 progress & not actively downloading
        if (video) {
            let _proxyPlaybackStarted = false;
            const _proxyPlayTimer = setTimeout(() => {
                if (!_proxyPlaybackStarted && currentPlayingStream === stream) {
                    if (video && (video.readyState >= 1 || (video.buffered && video.buffered.length > 0))) {
                        console.log('[MovieVerse] Video preloaded — hiding spinner and starting');
                        hideBuffering();
                        ensurePlaybackStarted(seekToTime);
                        return;
                    }
                    if (video && video.networkState === 2) {
                        // Still actively downloading initial moov atom — give it a bit more time
                        return;
                    }
                    console.warn('[MovieVerse] Proxy stream stalled after 18s — refreshing signed URLs');
                    _resolveAndReplayFreshStream(seekToTime);
                }
            }, 18000);

            const _onProxyProgress = () => {
                _proxyPlaybackStarted = true;
                clearTimeout(_proxyPlayTimer);
                video.removeEventListener('timeupdate', _onProxyProgress);
            };
            video.addEventListener('timeupdate', _onProxyProgress);

            // On hard video error → refresh
            const _onProxyError = () => {
                clearTimeout(_proxyPlayTimer);
                video.removeEventListener('timeupdate', _onProxyProgress);
                if (!_proxyPlaybackStarted && currentPlayingStream === stream) {
                    console.warn('[MovieVerse] Proxy stream video error — refreshing signed URLs');
                    _resolveAndReplayFreshStream(seekToTime);
                }
            };
            video.addEventListener('error', _onProxyError, { once: true });
        }

        ensurePlaybackStarted(seekToTime);
        _doSeekAfterPlay(seekToTime);
        return;
    }

    // Non-hakunaymatata CDN: try direct first, fall back to proxy on error
    console.log('[MovieVerse] Attempting direct CDN stream:', directUrl.slice(0, 60));
    _directStreamWorked = false;
    setCinemaVideoSource(directUrl, stream, titleText);

    if (video) {
        const onDirectError = () => {
            if (_directStreamWorked) return;
            if (isLiveSportPlayback() || (stream && stream.format === 'HLS')) return;
            console.warn('[MovieVerse] Direct CDN failed — falling back to proxy');
            _directStreamFailed = true;
            const resumeTime = video.currentTime || seekToTime || 0;
            setCinemaVideoSource(proxyUrl, stream, titleText);
            ensurePlaybackStarted(resumeTime);
            if (resumeTime > 0) {
                video.addEventListener('canplay', () => { video.currentTime = resumeTime; }, { once: true });
            }
        };
        video.addEventListener('error', onDirectError, { once: true });

        const onFirstPlay = () => {
            _directStreamWorked = true;
            video.removeEventListener('error', onDirectError);
            showToast('⚡ High-speed direct stream', 'info');
        };
        video.addEventListener('timeupdate', onFirstPlay, { once: true });
    }

    ensurePlaybackStarted(seekToTime);
    _doSeekAfterPlay(seekToTime);
}

function _doSeekAfterPlay(seekToTime) {
    if (seekToTime > 0) {
        safelyResumePlaybackAt(seekToTime);
    }
}

function switchToDirectMode() {
    currentPlaybackMode = 'direct';
    const modeSelect = document.getElementById('playbackModeSelect');
    if (modeSelect) modeSelect.value = 'direct';
    if (currentPlayingStream) {
        const t = plyrInstance ? plyrInstance.currentTime : 0;
        tryDirectThenProxy(currentPlayingStream, activeMediaMeta?.title, t);
    }
}

function isNoticeStream(s) {
    if (!s || !s.url) return true;
    const u = s.url.toLowerCase();
    if (u.includes('80da52722ee7de7a4303290af6783424') || u.includes('/other/') || u.includes('b164fbfb4347792950bdfbfb563d39d9') || u.includes('movieboxdownload')) {
        return true;
    }
    if (s.duration_sec && s.duration_sec <= 45 && s.size_mb > 0 && s.size_mb <= 5) {
        return true;
    }
    return false;
}

// ─── UNIFIED STREAM SERVER TESTER & AUTO-SWITCHING ENGINE ─────────────────────
let _currentProbeAbortController = null;
let _testedServersList = [];
let _activeServerObj = null;
let _playbackStallTimer = null;
let _lastObservedTime = 0;
let _inactivityTimer = null;

async function probeAndSelectServer(subjectId, title, year, isSeries, season, episode) {
    if (_currentProbeAbortController) {
        _currentProbeAbortController.abort();
    }
    _currentProbeAbortController = new AbortController();

    const loadingState = document.getElementById('playerLoadingState');
    const errorState = document.getElementById('playerErrorState');
    const chipsWrap = document.getElementById('playerProbeChips');
    if (loadingState) loadingState.style.display = 'flex';
    if (errorState) errorState.style.display = 'none';

    if (chipsWrap) {
        chipsWrap.innerHTML = `
            <span class="probe-chip" id="chip-direct"><span class="chip-dot"></span>S1: Direct 1080p</span>
        `;
    }

    try {
        const queryParams = new URLSearchParams({
            subject_id: subjectId || '',
            title: title || '',
            year: year || '',
            is_series: isSeries ? 'true' : 'false',
            season: season || 0,
            episode: episode || 0
        });

        const resp = await fetch(`/api/probe-servers?${queryParams.toString()}`, {
            signal: _currentProbeAbortController.signal
        });
        const data = await resp.json();
        _testedServersList = data.servers || [];

        // Update probe chips visual status
        _testedServersList.forEach(s => {
            const chip = document.getElementById(`chip-${s.id}`);
            if (chip) {
                if (s.status === 'healthy') {
                    chip.className = 'probe-chip healthy';
                    chip.innerHTML = `<span class="chip-dot"></span>${s.name.replace('Server ', 'S').split('(')[0]} (${s.latency_ms}ms) ✓`;
                } else {
                    chip.className = 'probe-chip failed';
                    chip.innerHTML = `<span class="chip-dot"></span>${s.name.replace('Server ', 'S').split('(')[0]} ✕`;
                }
            }
        });

        // Store active fallback servers for manual switching in settings menu
        activeFallbackServers = _testedServersList.filter(s => s.id !== 'direct');

        // Populate Gear Settings Server List + top-bar badge dropdown
        renderSettingsServerList(_testedServersList, data.best_server_id);
        renderInPlayerServerDropdown();

        if (data.best_server) {
            _activeServerObj = data.best_server;
            setTimeout(() => {
                if (loadingState) loadingState.style.display = 'none';
            }, 300);
            return data.best_server;
        } else {
            // All servers failed
            if (loadingState) loadingState.style.display = 'none';
            if (errorState) errorState.style.display = 'flex';
            return null;
        }
    } catch (err) {
        if (err.name === 'AbortError') return null;
        console.warn('Probe servers error:', err);
        if (loadingState) loadingState.style.display = 'none';
        if (errorState) errorState.style.display = 'flex';
        return null;
    }
}

function retryStreamServers() {
    const errorState = document.getElementById('playerErrorState');
    if (errorState) errorState.style.display = 'none';
    if (currentPlayingSubjectId) {
        quickPlay(currentPlayingSubjectId, activeMediaMeta?.title || 'Movie', 0);
    }
}

// ─── LOAD FALLBACK SERVERS IN BACKGROUND (lazy, non-blocking) ────────────────
async function _loadFallbackServersInBackground(subjectId, title, year, isSeries, season, episode) {
    // Cloud S2/S3 iframe servers removed; Tier-2 plays directly on Server 1 (Direct)
    activeFallbackServers = [];
    _testedServersList = [
        { id: 'direct', name: 'Server 1 (Direct)', status: activeStreamList.length > 0 ? 'healthy' : 'unknown', type: 'direct' }
    ];
    renderSettingsServerList(_testedServersList, 'direct');
    renderInPlayerServerDropdown();
    renderPlayerServerPills();
}

// ─── CLIENT-SIDE DIRECT STREAM RESOLUTION (bypasses datacenter VPS IP blocking) ─
async function clientResolveDirectStreams(subjectId, season = 0, episode = 0, detailPath = '', token = '') {
    if (!subjectId) return [];

    // Prioritize domains with proven full-CORS (Access-Control-Allow-Origin: *) support
    const candidateDomains = [
        'https://sflix.film',
        'https://movieboxonline.net',
        'https://movie-box.co',
        'https://h5-api.aoneroom.com',
        'https://123moviesfree.club'
    ];

    let dPath = detailPath || (activeMediaMeta && activeMediaMeta.detail_path) || '';
    if (!dPath) {
        // Try to read detail_path from DOM card if available
        const cardEl = document.getElementById('card-' + subjectId);
        if (cardEl && cardEl.dataset && cardEl.dataset.detailPath) {
            dPath = cardEl.dataset.detailPath;
        }
    }
    if (!dPath && activeMediaMeta && activeMediaMeta.title) {
        // Quick 1-item search to discover detail_path in under 150ms
        try {
            const cleanT = activeMediaMeta.title.replace(/\[.*?\]|\(.*?\)/g, '').trim();
            const sRes = await fetch(`/search?q=${encodeURIComponent(cleanT)}&per_page=1`).then(r => r.json());
            const first = (sRes.results || [])[0];
            if (first && first.detail_path) {
                dPath = first.detail_path;
                if (activeMediaMeta) activeMediaMeta.detail_path = dPath;
            }
        } catch { }
    }

    for (const domain of candidateDomains) {
        try {
            const playUrl = `${domain}/wefeed-h5api-bff/subject/play?subjectId=${subjectId}&se=${season}&ep=${episode}&detailPath=${encodeURIComponent(dPath)}&streamSignType=1&supportCodecs[hevc]=1&supportCodecs[h264]=1`;
            const headers = {
                'Accept': 'application/json',
                'x-client-info': '{"timezone":"Asia/Calcutta"}',
                'x-request-lang': 'en',
                'x-source': 'moviebox'
            };
            if (token) {
                headers['Authorization'] = `Bearer ${token}`;
            }

            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 4500);
            const res = await fetch(playUrl, { headers, mode: 'cors', signal: controller.signal });
            clearTimeout(timeoutId);

            if (res.ok) {
                const json = await res.json();
                const rawStreams = json.data?.streams || [];
                if (rawStreams.length > 0) {
                    const parsed = [];
                    for (const st of rawStreams) {
                        const url = st.url || '';
                        if (!url || isNoticeStream({ url })) continue;
                        const resStr = String(st.resolutions || '1080');
                        let qVal = 0;
                        for (const q of [2160, 1440, 1080, 720, 480, 360]) {
                            if (resStr.includes(String(q))) { qVal = q; break; }
                        }
                        if (!qVal) qVal = parseInt(resStr) || 1080;
                        parsed.push({
                            source: `Web CDN (${domain.replace('https://', '')})`,
                            format: st.format || 'MP4',
                            quality: `${qVal}p`,
                            quality_value: qVal,
                            resolution_tag: `${qVal}p`,
                            url: url,
                            size_mb: st.size ? Math.round(st.size / (1024 * 1024)) : 0,
                            codec: st.codecName || 'h264',
                            headers: {
                                Referer: `${domain}/`,
                                Origin: domain
                            }
                        });
                    }
                    if (parsed.length > 0) {
                        parsed.sort((a, b) => (b.quality_value || 0) - (a.quality_value || 0));
                        console.log(`[MovieVerse] Client resolved ${parsed.length} direct streams from ${domain}`);
                        return parsed;
                    }
                }
            }
        } catch (e) {
            // Silently try next domain
        }
    }
    return [];
}

// ─── QUICK PLAY (INSTANT — opens modal + starts ad IMMEDIATELY, streams load in parallel) ─
async function quickPlay(subjectId, title, startTime = 0) {
    if (!subjectId || subjectId === 'None' || subjectId === 'undefined') {
        showToast('Cannot play: invalid title ID', 'error');
        return;
    }

    // Stop and reset any previous video before changing state so timeupdate can NEVER leak into new movie
    const prevVid = getCinemaVideoElement();
    if (prevVid) {
        try { prevVid.pause(); prevVid.currentTime = 0; } catch { }
    }
    if (plyrInstance) {
        try { plyrInstance.pause(); plyrInstance.currentTime = 0; } catch { }
    }
    currentPlayingSubjectId = null;
    currentPlayingStream = null;

    // Reset previous playback & server state
    window._failedStreamUrls = new Set();
    window._triedTier2Fallback = false;
    activeFallbackServers = [];
    _testedServersList = [];
    activeStreamList = [];
    activeCaptionList = [];
    activeDubsList = [];
    currentTitleDubs = [];
    currentSelectedServer = 'direct';
    _drawerEpisodeData = null;
    _directStreamWorked = false;
    _directStreamFailed = false;
    window._fetchingDubsLock = false;
    // Clear ALL per-SID dubs locks so the background fetch can fire again for this title
    Object.keys(window).forEach(k => { if (k.startsWith('_dubsLock_')) delete window[k]; });

    // Reset iframe immediately
    const iframe = document.getElementById('cinemaIframe');
    if (iframe) { iframe.src = 'about:blank'; iframe.style.display = 'none'; }

    if (!activeMediaMeta || String(activeMediaMeta.subject_id) !== String(subjectId)) {
        activeMediaMeta = null;
    }
    currentPlayingSubjectId = subjectId;

    // Determine resume + episode info from saved progress
    const saved = getLastWatchedProgress(subjectId);
    let targetSe = 0;
    let targetEp = 0;
    const isPreKnownMovie = Boolean(activeMediaMeta && (activeMediaMeta.subject_type === 1 || activeMediaMeta.type === 'Movie'));

    // Only restore episode numbers for series; do NOT force resume timestamp unless startTime > 0 was explicitly requested
    if (saved && !isPreKnownMovie) {
        if (saved.season > 0) targetSe = Number(saved.season);
        if (saved.episode > 0) targetEp = Number(saved.episode);
    }
    currentSeason = targetSe;
    currentEpisode = targetEp;

    const isKnownSeries = !isPreKnownMovie && Boolean(
        (activeMediaMeta && (activeMediaMeta.type === 'Series' || activeMediaMeta.type === 'TV Series' || activeMediaMeta.subject_type === 2)) ||
        (targetSe > 0 || targetEp > 0)
    );
    if (isKnownSeries && targetSe === 0) targetSe = 1;
    if (isKnownSeries && targetEp === 0) targetEp = 1;
    currentSeason = targetSe;
    currentEpisode = targetEp;

    // ─── STEP 1: Open modal IMMEDIATELY (don't wait for network) ─────────────────
    const modal = document.getElementById('playerModal');
    if (modal) { modal.style.display = ''; modal.classList.add('active'); document.body.style.overflow = 'hidden'; }
    const baseTitle = title || (activeMediaMeta && activeMediaMeta.title) || 'Movie';
    const epSuffix = (isKnownSeries && targetEp > 0) ? ` • S${targetSe} E${targetEp}` : '';
    safeText('inPlayerTitle', `${baseTitle}${epSuffix}`);

    const loadingState = document.getElementById('playerLoadingState');
    const errorState = document.getElementById('playerErrorState');
    if (loadingState) loadingState.style.display = 'flex';
    if (errorState) errorState.style.display = 'none';

    const chipsWrap = document.getElementById('playerProbeChips');
    if (chipsWrap) chipsWrap.innerHTML = '<span class="probe-chip healthy"><span class="chip-dot"></span>Loading Stream…</span>';

    // ─── STEP 2: Kick off ad pre-roll IMMEDIATELY while streams fetch in background ─
    // The ad and network calls happen in parallel — critical for fast perceived start
    let adDoneResolve;
    const adDonePromise = new Promise(res => { adDoneResolve = res; });
    if (typeof AdEngine !== 'undefined') {
        AdEngine.runPrerollIfEligible(() => adDoneResolve());
    } else {
        adDoneResolve(); // No ad engine — resolve instantly
    }

    // ─── STEP 3: Fetch streams + captions + details concurrently ─────────────────
    const detailPath = (activeMediaMeta && activeMediaMeta.detail_path) ? activeMediaMeta.detail_path : '';
    const streamEndpoint = `/api/stream/${subjectId}?se=${targetSe}&ep=${targetEp}${detailPath ? '&detail_path=' + encodeURIComponent(detailPath) : ''}`;

    try {
        const streamPromise = fetch(streamEndpoint).then(r => r.json()).catch(() => ({ streams: [] }));
        const captionPromise = fetch(`/api/stream/${subjectId}/captions?se=${targetSe}&ep=${targetEp}`).then(r => r.json()).catch(() => ({ captions: [] }));
        const detailPromise = _fetchDetail(subjectId).catch(() => null);
        const clientDirectPromise = (!String(subjectId).startsWith('t2m:') && !String(subjectId).startsWith('tt') && detailPath)
            ? clientResolveDirectStreams(subjectId, targetSe, targetEp, detailPath, '').catch(() => [])
            : Promise.resolve([]);

        // Race browser-direct Tier-1 against backend /api/stream so VPS-blocked IPs don't stall 55s on Tier-2
        const raced = await Promise.race([
            streamPromise.then(res => ({ kind: 'server', res })),
            clientDirectPromise.then(cs => (cs && cs.length > 0)
                ? { kind: 'client', cs }
                : streamPromise.then(res => ({ kind: 'server', res }))),
        ]);
        const streamRes = raced.kind === 'server'
            ? raced.res
            : { streams: raced.cs, dubs: [], season: targetSe, episode: targetEp, detail_path: detailPath };
        if (raced.kind === 'client') {
            streamPromise.then(srv => {
                if (srv && srv.dubs && srv.dubs.length > (activeDubsList || []).length) {
                    activeDubsList = srv.dubs;
                    currentTitleDubs = srv.dubs;
                    try { renderSettingsAudioList(activeDubsList); renderInPlayerAudioPopover(); } catch { }
                }
            }).catch(() => { });
        }
        const captionData = { captions: [] };
        const detail = _getCachedDetail(subjectId) || null;

        captionPromise.then(cRes => {
            const caps = (cRes && cRes.captions) ? cRes.captions : [];
            if (caps.length > 0) {
                activeCaptionList = caps;
                try { renderSettingsSubsList(activeCaptionList); } catch { }
                const eng = caps.find(c => (c.language || '').toLowerCase().includes('eng')) || caps[0];
                if (eng && eng.url && !currentSelectedCaption) {
                    currentSelectedCaption = eng.url;
                    try { changePlayerSubtitle(eng.url); } catch { }
                }
            }
        }).catch(() => { });

        detailPromise.then(dRes => {
            if (dRes && dRes.title) {
                _setCachedDetail(subjectId, dRes);
                activeMediaMeta = dRes;
                if (dRes.dubs && dRes.dubs.length > (activeDubsList || []).length) {
                    activeDubsList = dRes.dubs;
                    currentTitleDubs = dRes.dubs;
                    try { renderSettingsAudioList(activeDubsList); renderInPlayerAudioPopover(); } catch { }
                }
            }
        }).catch(() => { });

        const streamData = streamRes || { streams: [] };

        // Cache fetched detail for fast re-use in openDetailsModal
        if (detail && detail.title) _setCachedDetail(subjectId, detail);

        const rawStreams = streamData.streams || [];
        const cleanStreams = rawStreams.filter(s => !isNoticeStream(s));
        activeStreamList = cleanStreams.length > 0 ? cleanStreams : rawStreams;
        activeCaptionList = captionData.captions || [];

        // Collect dubs from ALL sources — merge stream endpoint + detail fetch + existing meta.
        // Always prefer the longest list; never replace a full list with a shorter one.
        let dubs = [];
        const streamDubs = (streamData && streamData.dubs) ? streamData.dubs : [];
        const detailDubs = (detail && detail.dubs) ? detail.dubs : [];
        // Pick the larger of stream dubs vs detail dubs
        if (streamDubs.length >= detailDubs.length && streamDubs.length > 0) dubs = streamDubs;
        else if (detailDubs.length > 0) dubs = detailDubs;
        activeDubsList = dubs;
        currentTitleDubs = dubs;
        // Also save original subject ID for the dubs lock system
        activeOriginalSubjectId = (detail && detail.original_subject_id)
            ? String(detail.original_subject_id)
            : (streamData && streamData.subject_id ? String(streamData.subject_id) : String(subjectId));
        activeMediaMeta = detail || { title, cover: streamData.cover };
        // Cloud S2/S3 iframe fallback servers disabled; S1 Direct handles MovieBox + Tier-2
        activeFallbackServers = [];

        // Post-fetch strict type check
        const isDetectedSeries = Boolean(
            (activeMediaMeta && (activeMediaMeta.subject_type === 2 || activeMediaMeta.type === 'Series' || activeMediaMeta.type === 'TV Series')) ||
            (streamData && (streamData.season > 0 || streamData.episode > 0)) ||
            targetSe > 0 ||
            targetEp > 0
        );
        const isActuallyMovie = !isDetectedSeries && Boolean(activeMediaMeta && (activeMediaMeta.subject_type === 1 || activeMediaMeta.type === 'Movie'));
        if (isActuallyMovie) {
            targetSe = 0; targetEp = 0; currentSeason = 0; currentEpisode = 0;
        } else if (isDetectedSeries) {
            if (targetSe === 0) targetSe = 1;
            if (targetEp === 0) targetEp = 1;
            currentSeason = targetSe;
            currentEpisode = targetEp;
        }
        const isFinalSeries = isDetectedSeries;

        renderSettingsAudioList(activeDubsList);
        renderSettingsSubsList(activeCaptionList);

        // ─── RESOLVE S1 DIRECT STREAMS CLIENT-SIDE IF VPS RETURNED 0 STREAMS ───
        if (activeStreamList.length === 0) {
            const clientSid = (streamData.resolved_subject_id && !String(streamData.resolved_subject_id).startsWith('tt'))
                ? streamData.resolved_subject_id
                : subjectId;
            const clientDetailPath = streamData.detail_path || detailPath || (detail && detail.detail_path) || '';
            const clientToken = streamData.token || '';
            const clientStreams = await clientResolveDirectStreams(clientSid, targetSe, targetEp, clientDetailPath, clientToken);
            if (clientStreams && clientStreams.length > 0) {
                activeStreamList = clientStreams;
            }
        }

        // Coming soon check
        if ((detail && detail.coming_soon && activeStreamList.length === 0) || (streamData && streamData.coming_soon && activeStreamList.length === 0)) {
            if (loadingState) loadingState.style.display = 'none';
            showToast(`"${title}" has not been released yet (Coming Soon)`, 'info');
            closePlayerModal();
            return;
        }

        // ─── STEP 4: Start buffering IMMEDIATELY — do not block playback start on ad ─
        const year = (activeMediaMeta && activeMediaMeta.release_date) ? activeMediaMeta.release_date.slice(0, 4) : '';

        if (activeStreamList.length > 0) {
            const playable = activeStreamList.filter(s => s.format !== 'DASH' && !s.url.includes('.mpd'));
            const bestStream = playable.find(s => (s.quality === '1080p' || s.quality === '720p') && (!s.codec || s.codec.toLowerCase().includes('h264')))
                || playable.find(s => s.quality === '1080p')
                || playable.find(s => s.quality === '720p')
                || (playable.length > 0 ? playable[0] : activeStreamList[0]);
            currentSelectedServer = 'direct';

            if (chipsWrap) chipsWrap.innerHTML = `<span class="probe-chip healthy"><span class="chip-dot"></span>Direct ${bestStream.quality || '1080p'} ✓</span>`;
            const directServers = [];
            const seenSrvKeys = new Set();
            const srvPool = playable.length > 0 ? playable : activeStreamList;
            srvPool.forEach((s, idx) => {
                const srvName = s.source || `Direct Server ${idx + 1}`;
                const k = `${srvName}|${s.quality || ''}|${s.url}`;
                if (seenSrvKeys.has(k)) return;
                seenSrvKeys.add(k);
                const id = directServers.length === 0 ? 'direct' : `direct_${directServers.length + 1}`;
                directServers.push({
                    id,
                    name: directServers.length === 0 ? `⚡ S1 Direct (${s.quality || '1080p'})` : `⚡ S${directServers.length + 1} ${srvName} (${s.quality || 'HD'})`,
                    status: 'healthy',
                    latency_ms: 0,
                    type: 'direct',
                    stream_meta: s,
                });
            });
            _testedServersList = directServers.length > 0
                ? directServers
                : [{ id: 'direct', name: '⚡ S1 Direct (1080p Ultra HD)', status: 'healthy', latency_ms: 0, type: 'direct', stream_meta: bestStream }];
            renderSettingsServerList(_testedServersList, 'direct');

            // Use real duration if available (from stream metadata or detail); never invent a fake 50m guess
            window._fallbackDurationSec = (bestStream && bestStream.duration_sec > 0)
                ? Number(bestStream.duration_sec)
                : ((detail && detail.duration_seconds > 0) ? Number(detail.duration_seconds) : 0);
            if (Array.isArray(bestStream.audio_tracks) && bestStream.audio_tracks.length > 0) {
                window._detectedStreamAudioTracks = bestStream.audio_tracks.map(t => ({
                    ...t,
                    name: t.language_name || t.title || `Track ${(t.audio_ordinal || 0) + 1}`,
                    lang: t.language_code || '',
                }));
                window._selectedStreamAudioTrackIndex = 0;
            } else {
                window._detectedStreamAudioTracks = [];
                window._selectedStreamAudioTrackIndex = 0;
            }
            playInCinemaModal(encodeURIComponent(JSON.stringify(bestStream)), startTime);

            // Preload fallback servers immediately — non-blocking
            _loadFallbackServersInBackground(subjectId, title, year, isFinalSeries, targetSe, targetEp);

            // Poll background-verified Tier-2 dubs if playing a Cloud P2P stream with <= 1 dub
            if (bestStream && String(bestStream.source || '').includes('Cloud P2P') && (activeDubsList || []).length <= 1) {
                setTimeout(async () => {
                    try {
                        const dRes = await fetch(
                            `/api/dubs/${encodeURIComponent(subjectId)}?title=${encodeURIComponent((activeMediaMeta && activeMediaMeta.title) || title || '')}&year=${encodeURIComponent(year || '')}&se=${targetSe}&ep=${targetEp}&type=${isFinalSeries ? 'series' : 'movie'}`
                        ).then(r => r.json());
                        if (dRes && Array.isArray(dRes.dubs) && dRes.dubs.length > (activeDubsList || []).length) {
                            activeDubsList = dRes.dubs;
                            currentTitleDubs = dRes.dubs;
                            try { renderSettingsAudioList(activeDubsList); renderInPlayerAudioPopover(); } catch { }
                        }
                    } catch { }
                }, 4000);
            }

            // When ad finishes or is dismissed, ensure playback is rolling and hide loading
            adDonePromise.then(() => {
                if (loadingState) loadingState.style.display = 'none';
                ensurePlaybackStarted(startTime);
            });
        } else if (streamData && streamData.coming_soon) {
            if (chipsWrap) chipsWrap.innerHTML = '<span class="probe-chip failed"><span class="chip-dot"></span>Coming Soon</span>';
            if (loadingState) loadingState.style.display = 'none';
            if (errorState) errorState.style.display = 'flex';
            showToast(`"${title}" is Coming Soon (not released yet).`, 'warning');
        } else {
            // No verified S1 (MovieBox or Tier-2) stream available — do NOT fall back to VidSrc/MultiEmbed iframes
            if (chipsWrap) chipsWrap.innerHTML = '<span class="probe-chip failed"><span class="chip-dot"></span>S1 Unavailable</span>';
            if (loadingState) loadingState.style.display = 'none';
            if (errorState) errorState.style.display = 'flex';
            showToast(`No verified S1 stream found for "${title}". Try a different title.`, 'error');
        }
    } catch (err) {
        if (loadingState) loadingState.style.display = 'none';
        if (errorState) errorState.style.display = 'flex';
        showToast(`Stream failed: ${err.message}`, 'error');
    }
}

// ─── UNIFIED SETTINGS MENU CONTROLLER (GEAR ICON) ───────────────────────────
function togglePlayerSettingsMenu(e) {
    if (e) e.stopPropagation();
    const menu = document.getElementById('playerUnifiedSettingsMenu');
    if (!menu) return;
    menu.classList.toggle('open');
    if (menu.classList.contains('open')) {
        backToSettingsMain();
    }
}

function openSettingsSubpage(subpage) {
    const pages = document.querySelectorAll('.settings-menu-page');
    pages.forEach(p => p.classList.remove('active'));
    const target = document.getElementById(`settingsPage${subpage.charAt(0).toUpperCase() + subpage.slice(1)}`);
    if (target) target.classList.add('active');

    // Always re-render lists on demand so they're never stale / empty
    if (subpage === 'quality') {
        const streams = (activeStreamList && activeStreamList.length > 0) ? activeStreamList : [];
        const active = currentPlayingStream || null;
        renderSettingsQualityList(streams, active);
    }
    if (subpage === 'audio') {
        renderSettingsAudioList(activeDubsList || []);
    }
    if (subpage === 'subs') {
        renderSettingsSubsList(activeCaptionList || []);
    }
}

function openSettingsWithSubpage(subpage, event) {
    if (event) event.stopPropagation();
    const menu = document.getElementById('playerUnifiedSettingsMenu');
    if (!menu) return;
    if (!menu.classList.contains('open')) {
        menu.classList.add('open');
    }
    openSettingsSubpage(subpage);
}

function backToSettingsMain() {
    const pages = document.querySelectorAll('.settings-menu-page');
    pages.forEach(p => p.classList.remove('active'));
    const main = document.getElementById('settingsPageMain');
    if (main) main.classList.add('active');
}

// Close settings menu when clicking outside
document.addEventListener('click', (e) => {
    const menu = document.getElementById('playerUnifiedSettingsMenu');
    const gearBtn = document.getElementById('playerGearBtn');
    const qBtn = document.getElementById('playerBottomQualityBtn');
    const sBtn = document.getElementById('playerBottomSubsBtn');
    const aBtn = document.getElementById('playerBottomAudioBtn');
    const qBadge = document.getElementById('inPlayerQualityBadge');
    const dBadge = document.getElementById('inPlayerDubBadge');

    if (menu && menu.classList.contains('open')) {
        const isClickOnToggle = (gearBtn && gearBtn.contains(e.target)) ||
            (qBtn && qBtn.contains(e.target)) ||
            (sBtn && sBtn.contains(e.target)) ||
            (aBtn && aBtn.contains(e.target)) ||
            (qBadge && qBadge.contains(e.target)) ||
            (dBadge && dBadge.contains(e.target));
        if (!menu.contains(e.target) && !isClickOnToggle) {
            menu.classList.remove('open');
        }
    }
});

function renderSettingsServerList(servers, activeId) {
    const wrap = document.getElementById('settingsServerOptions');
    if (!wrap) return;
    if (!servers || servers.length === 0) {
        wrap.innerHTML = '<div style="padding:10px; color:#94a3b8; font-size:12px;">No servers detected</div>';
        return;
    }
    wrap.innerHTML = servers.map(s => {
        const isSel = (s.id === (currentSelectedServer || activeId));
        const icon = s.id === 'direct' ? '⚡' : '☁';
        const isHealthy = s.status === 'healthy';
        const tag = isHealthy
            ? `<span style="color:#10b981; font-size:11px; font-weight:700;">${s.latency_ms ? s.latency_ms + 'ms' : 'Fast'} ✓</span>`
            : `<span style="color:#ef4444; font-size:11px;">Offline</span>`;
        return `
            <button class="settings-opt-item ${isSel ? 'active' : ''}" onclick="selectServerFromGear('${s.id}')">
                <span>${icon} ${escapeHtml(s.name)}</span>
                <span style="display:flex; align-items:center; gap:6px;">
                    ${tag}
                    ${isSel ? '<span style="color:#ff4d4f; font-weight:800;">✓</span>' : ''}
                </span>
            </button>
        `;
    }).join('');
}

function selectServerFromGear(serverId) {
    changePlayerServer(serverId);
    const menu = document.getElementById('playerUnifiedSettingsMenu');
    if (menu) menu.classList.remove('open');
}

const PICTURE_ENHANCE_MODES = [
    { id: 'off', label: 'Off', filter: 'none' },
    { id: 'hd', label: 'HD Boost', filter: 'contrast(1.06) saturate(1.08) brightness(1.02)' },
    { id: 'crisp', label: 'Cinema Crisp', filter: 'url(#mvSharpenFilter) contrast(1.08) saturate(1.10) brightness(1.02)' },
];

function applyPictureEnhance(modeId) {
    const saved = modeId || localStorage.getItem('mv_picture_enhance') || 'off';
    const mode = PICTURE_ENHANCE_MODES.find(m => m.id === saved) || PICTURE_ENHANCE_MODES[0];
    const video = getCinemaVideoElement();
    if (video) {
        video.style.filter = mode.filter;
    }
    safeText('settingsValEnhance', mode.label);
    return mode;
}

function cyclePictureEnhance() {
    const cur = localStorage.getItem('mv_picture_enhance') || 'off';
    const idx = PICTURE_ENHANCE_MODES.findIndex(m => m.id === cur);
    const next = PICTURE_ENHANCE_MODES[(idx + 1) % PICTURE_ENHANCE_MODES.length];
    try { localStorage.setItem('mv_picture_enhance', next.id); } catch { }
    applyPictureEnhance(next.id);
    showToast(`✨ Picture Enhance: ${next.label}`, 'info');
}

function renderSettingsQualityList(streams, activeStream) {
    const wrap = document.getElementById('settingsQualityOptions');
    if (!wrap) return;

    const streamList = streams || activeStreamList || [];
    const playable = streamList.filter(s => s && s.format !== 'DASH' && !s.url.includes('.mpd'));
    let listToRender = playable.length > 0 ? playable : streamList;

    if (activeStream && !listToRender.find(s => s.url === activeStream.url)) {
        listToRender = [activeStream, ...listToRender];
    }

    // Deduplicate identical resolutions while preserving distinct qualities (1080p, 720p, 480p, etc.)
    const seenQualities = new Set();
    const distinctList = [];
    for (const s of listToRender) {
        const qKey = `${s.quality || '1080p'}_${s.format || 'MP4'}`;
        if (!seenQualities.has(qKey)) {
            seenQualities.add(qKey);
            distinctList.push(s);
        }
    }
    const finalRenderList = distinctList.length > 0 ? distinctList : listToRender;

    if (!finalRenderList.length) {
        const q = activeStream ? (activeStream.quality || '1080p') : '1080p';
        const f = activeStream ? (activeStream.format || 'MP4') : 'MP4';
        safeText('settingsValQuality', q);
        safeText('inPlayerQualityBadge', `${q} ▾`);
        wrap.innerHTML = `
            <button class="settings-opt-item active">
                <span>📺 ${escapeHtml(q)} (${escapeHtml(f)})</span>
                <span style="color:#ff4d4f; font-weight:800;">✓</span>
            </button>
            <div style="padding:8px 12px; color:#94a3b8; font-size:11px;">Single direct stream available for this title</div>
        `;
        return;
    }

    wrap.innerHTML = finalRenderList.map(s => {
        const isSel = Boolean(activeStream && (s.url === activeStream.url || s.quality === activeStream.quality));
        const qualityName = s.quality || '1080p';
        const formatName = s.format || 'MP4';
        const sizeInfo = s.size_mb > 0 ? ` · ${s.size_mb} MB` : '';
        const isDash = formatName === 'DASH' || s.url.includes('.mpd');
        const formatLabel = isDash ? 'Adaptive HD' : formatName;
        if (isSel) {
            safeText('settingsValQuality', qualityName);
            safeText('inPlayerQualityBadge', `${qualityName} ▾`);
        }
        return `
            <button class="settings-opt-item ${isSel ? 'active' : ''}" onclick="selectQualityFromGear('${encodeURIComponent(JSON.stringify(s))}', '${escapeAttr(qualityName)}')">
                <span>📺 ${escapeHtml(qualityName)} (${escapeHtml(formatLabel)}${sizeInfo})</span>
                ${isSel ? '<span style="color:#ff4d4f; font-weight:800;">✓</span>' : ''}
            </button>
        `;
    }).join('');
}

function selectQualityFromGear(encodedStream, qualityLabel) {
    changePlayerQuality(encodedStream);
    safeText('settingsValQuality', qualityLabel || '1080p');
    safeText('inPlayerQualityBadge', `${qualityLabel || '1080p'} ▾`);
    const menu = document.getElementById('playerUnifiedSettingsMenu');
    if (menu) menu.classList.remove('open');
}

window._detectedStreamAudioTracks = [];
window._selectedStreamAudioTrackIndex = 0;

function selectStreamAudioTrack(trackIndex, trackName) {
    window._selectedStreamAudioTrackIndex = trackIndex;
    const tracks = window._detectedStreamAudioTracks || [];
    const chosen = tracks[trackIndex];
    if (chosen && chosen.hls_url) {
        const video = getCinemaVideoElement();
        const resumeTime = (video && isFinite(video.currentTime) && video.currentTime > 0) ? video.currentTime : 0;
        const swapped = { ...(currentPlayingStream || {}), format: 'HLS', url: chosen.hls_url };
        currentPlayingStream = swapped;
        tryDirectThenProxy(swapped, (activeMediaMeta && activeMediaMeta.title) || '', resumeTime);
    } else if (typeof hlsInstance !== 'undefined' && hlsInstance && hlsInstance.audioTracks && hlsInstance.audioTracks[trackIndex]) {
        try { hlsInstance.audioTrack = trackIndex; } catch (e) { console.warn(e); }
    } else {
        const video = getCinemaVideoElement();
        if (video && video.audioTracks && video.audioTracks[trackIndex]) {
            for (let i = 0; i < video.audioTracks.length; i++) {
                video.audioTracks[i].enabled = (i === trackIndex);
            }
        }
    }
    safeText('settingsValAudio', trackName || 'Audio');
    safeText('inPlayerDubBadge', `${trackName || 'Audio'} ▾`);
    safeText('inPlayerCurrentAudioText', `Audio: ${trackName || 'Audio'}`);
    const menu = document.getElementById('playerUnifiedSettingsMenu');
    if (menu) menu.classList.remove('open');
    renderSettingsAudioList(activeDubsList);
    renderInPlayerAudioPopover();
    showToast(`Audio Track: ${trackName || 'Switched'}`);
}

function _cleanDubDisplayName(rawName) {
    if (!rawName) return 'Audio Track';
    let n = String(rawName).trim();
    const low = n.toLowerCase();
    if (low.includes('sub dub')) {
        n = n.replace(/sub\s*dub/gi, 'Dub').trim();
    }
    if (low === 'esla' || low === 'esla dub' || low === 'es-la' || low === 'spanishlatam' || low === 'spanish latam' || low === 'espn' || low === 'latino') return 'Spanish (Latin America)';
    if (low === 'es' || low === 'espanol' || low === 'español' || low === 'spanish' || low === 'castellano') return 'Spanish Dub';
    if (low === 'ptbr' || low === 'ptbr dub' || low === 'pt-br') return 'Portuguese (Brazil)';
    if (low === 'en' || low === 'en dub' || low === 'eng') return 'English Dub';
    if (low === 'ja' || low === 'ja dub' || low === 'jpn') return 'Japanese Original';
    if (low === 'hi' || low === 'hi dub' || low === 'hin') return 'Hindi Dub';
    if (low === 'ta' || low === 'tamil') return 'Tamil Dub';
    if (low === 'te' || low === 'telugu') return 'Telugu Dub';
    return n;
}

function _getAudioLangFlag(name) {
    const n = (name || '').toLowerCase();
    if (n.includes('hindi')) return '🇮🇳';
    if (n.includes('tamil') || n.includes('telugu') || n.includes('bengali') || n.includes('malayalam') || n.includes('kannada') || n.includes('punjabi')) return '🇮🇳';
    if (n.includes('japanese') || n.includes('ja')) return '🇯🇵';
    if (n.includes('english') || n.includes('en')) return '🇺🇸';
    if (n.includes('spanish') || n.includes('esla') || n.includes('espn') || n.includes('es') || n.includes('latino')) return '🇪🇸';
    if (n.includes('portuguese') || n.includes('ptbr') || n.includes('pt')) return '🇧🇷';
    if (n.includes('french') || n.includes('fr')) return '🇫🇷';
    if (n.includes('german') || n.includes('de')) return '🇩🇪';
    if (n.includes('korean') || n.includes('ko')) return '🇰🇷';
    if (n.includes('chinese') || n.includes('zh')) return '🇨🇳';
    return '🌐';
}

function renderSettingsAudioList(dubs) {
    const wrap = document.getElementById('settingsAudioOptions');
    if (!wrap) return;

    let dubsList = (dubs && dubs.length > 0)
        ? dubs
        : ((currentTitleDubs && currentTitleDubs.length > 0)
            ? currentTitleDubs
            : ((activeDubsList && activeDubsList.length > 0)
                ? activeDubsList
                : ((activeMediaMeta && activeMediaMeta.dubs) || [])));

    // Defensively purge any subtitle-only releases (type == 1 or subtitles in name)
    dubsList = (dubsList || []).filter(d => {
        if (!d || d.type === 1) return false;
        const ln = (d.lang_name || d.language || '').toLowerCase();
        if (ln.includes('(subtitles)') || ln.includes('sub dub') || ln.includes('subtitle') || (ln.includes('sub') && !ln.includes('dub'))) return false;
        return true;
    });

    // If dubs list is incomplete, fetch details from the ORIGINAL subject (not the current dub SID).
    // Using currentPlayingSubjectId here is wrong when the user has switched to a dub:
    // the dub's own detail only has 1 entry, overwriting the full list.
    const origSid = activeOriginalSubjectId ||
        (activeMediaMeta && activeMediaMeta.subject_id ? String(activeMediaMeta.subject_id) : currentPlayingSubjectId);
    if ((!dubsList || dubsList.length <= 1) && origSid && !window[`_dubsLock_${origSid}`]) {
        window[`_dubsLock_${origSid}`] = true;
        fetch(`/detail/${origSid}`)
            .then(r => r.json())
            .then(d => {
                window[`_dubsLock_${origSid}`] = false;
                if (d && d.dubs && d.dubs.length > (activeDubsList || []).length) {
                    activeDubsList = d.dubs;
                    currentTitleDubs = d.dubs;
                    renderSettingsAudioList(d.dubs);
                    renderInPlayerAudioPopover();
                } else {
                    // Secondary fallback: /api/stream on the ORIGINAL SID
                    fetch(`/api/stream/${origSid}?se=1&ep=1`)
                        .then(r => r.json())
                        .then(st => {
                            if (st && st.dubs && st.dubs.length > (activeDubsList || []).length) {
                                activeDubsList = st.dubs;
                                currentTitleDubs = st.dubs;
                                renderSettingsAudioList(st.dubs);
                                renderInPlayerAudioPopover();
                            }
                        })
                        .catch(() => { });
                }
            })
            .catch(() => { window[`_dubsLock_${origSid}`] = false; });
    }

    const originalSubId = activeOriginalSubjectId ||
        ((activeMediaMeta && activeMediaMeta.subject_id) ? String(activeMediaMeta.subject_id) : '');

    let html = '';

    // Show ONLY verified (or checking) separate language versions — never unverified/unavailable or embedded tracks
    const visibleDubs = (dubsList || []).filter(d => {
        if (!d || d.type === 1) return false;
        const st = d.verification_status;
        return st === 'verified' || st === 'checking' || (!st && d.original);
    });
    if (visibleDubs.length > 0) {
        visibleDubs.forEach(d => {
            const isSel = (String(d.subject_id) === String(currentPlayingSubjectId)) ||
                (!currentPlayingSubjectId && (d.original || String(d.subject_id) === String(originalSubId)));
            const isChecking = d.verification_status === 'checking';
            let rawName = d.lang_name || d.language || 'Audio Track';
            let name = _cleanDubDisplayName(rawName);
            const isAD = /description|descriptive|\[ad\]|\(ad\)|visual/i.test(name);
            if (isAD && !name.toLowerCase().includes('audio description')) {
                name = `${name} - Audio Description`;
            } else if (d.original && !name.toLowerCase().includes('original')) {
                name = `${name} (Original)`;
            }
            const flag = _getAudioLangFlag(name);
            if (isSel) {
                safeText('settingsValAudio', name);
                safeText('inPlayerDubBadge', `${name} ▾`);
            }
            html += `
                <button class="settings-opt-item ${isSel ? 'active' : ''}" ${isChecking ? 'disabled' : ''} onclick="selectAudioFromGear('${d.subject_id}', '${escapeAttr(name)}')">
                    <span>${isAD ? '🎙' : flag} ${escapeHtml(name)}${isChecking ? ' (Checking…)' : ''}</span>
                    ${isSel ? '<span style="color:#ff4d4f; font-weight:800;">✓</span>' : ''}
                </button>
            `;
        });
    } else {
        html += `
            <button class="settings-opt-item active" onclick="selectAudioFromGear('${originalSubId}', 'Original Audio')">
                <span>🌐 Original Audio</span>
                <span style="color:#ff4d4f; font-weight:800;">✓</span>
            </button>
        `;
    }

    wrap.innerHTML = html;
}

function renderInPlayerAudioPopover() {
    const inPlayerAudioList = document.getElementById('inPlayerAudioList');
    if (!inPlayerAudioList) return;

    let dubsToUse = (currentTitleDubs && currentTitleDubs.length > 0)
        ? currentTitleDubs
        : ((activeDubsList && activeDubsList.length > 0)
            ? activeDubsList
            : ((activeMediaMeta && activeMediaMeta.dubs) || []));

    // Defensively purge any subtitle-only releases (type == 1 or subtitles in name)
    dubsToUse = (dubsToUse || []).filter(d => {
        if (!d || d.type === 1) return false;
        const ln = (d.lang_name || d.language || '').toLowerCase();
        if (ln.includes('(subtitles)') || ln.includes('sub dub') || ln.includes('subtitle') || (ln.includes('sub') && !ln.includes('dub'))) return false;
        return true;
    });

    // If dubs list is not populated yet, fetch details from ORIGINAL SID (not current dub SID)
    const origSid2 = activeOriginalSubjectId ||
        (activeMediaMeta && activeMediaMeta.subject_id ? String(activeMediaMeta.subject_id) : currentPlayingSubjectId);
    if ((!dubsToUse || dubsToUse.length <= 1) && origSid2 && !window[`_dubsLock_${origSid2}`]) {
        window[`_dubsLock_${origSid2}`] = true;
        fetch(`/detail/${origSid2}`)
            .then(r => r.json())
            .then(d => {
                window[`_dubsLock_${origSid2}`] = false;
                if (d && d.dubs && d.dubs.length > (activeDubsList || []).length) {
                    activeDubsList = d.dubs;
                    currentTitleDubs = d.dubs;
                    renderSettingsAudioList(d.dubs);
                    renderInPlayerAudioPopover();
                } else {
                    fetch(`/api/stream/${origSid2}?se=1&ep=1`)
                        .then(r => r.json())
                        .then(st => {
                            window[`_dubsLock_${origSid2}`] = false;
                            if (st && st.dubs && st.dubs.length > (activeDubsList || []).length) {
                                activeDubsList = st.dubs;
                                currentTitleDubs = st.dubs;
                                renderSettingsAudioList(st.dubs);
                                renderInPlayerAudioPopover();
                            }
                        })
                        .catch(() => { window[`_dubsLock_${origSid2}`] = false; });
                }
            })
            .catch(() => { window[`_dubsLock_${origSid2}`] = false; });
    }


    const originalSubId = activeOriginalSubjectId ||
        ((activeMediaMeta && activeMediaMeta.subject_id) ? String(activeMediaMeta.subject_id) : '');

    let html = '';

    const visibleDubs = (dubsToUse || []).filter(d => {
        if (!d) return false;
        const st = d.verification_status;
        return st === 'verified' || st === 'checking' || (!st && d.original);
    });
    if (visibleDubs.length > 0) {
        visibleDubs.forEach(d => {
            const isSel = (String(d.subject_id) === String(currentPlayingSubjectId)) ||
                (!currentPlayingSubjectId && (d.original || String(d.subject_id) === String(originalSubId)));
            const isChecking = d.verification_status === 'checking';
            let rawName = d.lang_name || d.language || 'Audio Track';
            let name = _cleanDubDisplayName(rawName);
            const isAD = /description|descriptive|\[ad\]|\(ad\)|visual/i.test(name);
            if (isAD && !name.toLowerCase().includes('audio description')) {
                name = `${name} - Audio Description`;
            } else if (d.original && !name.toLowerCase().includes('original')) {
                name = `${name} (Original)`;
            }
            const flag = _getAudioLangFlag(name);
            html += `<button class="popover-item ${isSel ? 'active' : ''}" ${isChecking ? 'disabled' : ''} onclick="selectInPlayerAudio('${d.subject_id}', '${escapeAttr(name)}')">
                <span>${isAD ? '🎙' : flag} ${escapeHtml(name)}${isChecking ? ' (Checking…)' : ''}</span>
                ${isSel ? '<span>✓</span>' : ''}
            </button>`;
        });
    } else {
        html += `<button class="popover-item active" onclick="selectInPlayerAudio('${originalSubId}', 'Original Audio')">
            <span>🌐 Original Audio</span>
            <span>✓</span>
        </button>`;
    }

    inPlayerAudioList.innerHTML = html;
}

function selectAudioFromGear(dubSubjectId, dubName) {
    changePlayerAudioDub(dubSubjectId);
    const menu = document.getElementById('playerUnifiedSettingsMenu');
    if (menu) menu.classList.remove('open');
}

function renderSettingsSubsList(captions) {
    const wrap = document.getElementById('settingsSubsOptions');
    if (!wrap) return;
    const curSub = (typeof currentSelectedCaption !== 'undefined') ? currentSelectedCaption : '';
    let html = `<button class="settings-opt-item ${(!curSub) ? 'active' : ''}" onclick="changePlayerSubtitle('')">
        <span>Off</span>
        ${(!curSub) ? '<span style="color:#ff4d4f; font-weight:800;">✓</span>' : ''}
    </button>`;
    if (captions && captions.length > 0) {
        const seenUrls = new Set();
        const seenLangs = new Set();
        const uniqueCaptions = captions.filter(c => {
            if (!c || !c.url || seenUrls.has(c.url)) return false;
            const rawLbl = String(c.lang_name || c.language || c.code || 'English');
            const normLbl = rawLbl.replace(/\s*\(.*?\)/g, '').trim().toLowerCase();
            if (normLbl && seenLangs.has(normLbl)) return false;
            seenUrls.add(c.url);
            if (normLbl) seenLangs.add(normLbl);
            return true;
        });
        html += uniqueCaptions.map(c => {
            const isSel = (curSub === c.url);
            const label = c.lang_name || c.language || 'English';
            return `
                <button class="settings-opt-item ${isSel ? 'active' : ''}" onclick="changePlayerSubtitle('${escapeAttr(c.url)}')">
                    <span>💬 ${escapeHtml(label)}</span>
                    ${isSel ? '<span style="color:#ff4d4f; font-weight:800;">✓</span>' : ''}
                </button>
            `;
        }).join('');
    } else {
        html += `<div style="padding:10px 14px; color:#94a3b8; font-size:12px;">Click "Search Online" above to auto-match subtitles for this title.</div>`;
    }
    wrap.innerHTML = html;
}

// ─── UNIFIED CONTROLS EVENT HANDLERS ────────────────────────────────────────
function toggleCinemaPlayPause() {
    const video = getCinemaVideoElement();
    if (!video) return;
    if (video.paused) {
        video.play().catch(() => { });
    } else {
        video.pause();
    }
    updatePlayPauseIcon();
}

function updatePlayPauseIcon() {
    const video = getCinemaVideoElement();
    const icon = document.getElementById('playPauseIcon');
    if (!icon || !video) return;
    if (video.paused) {
        icon.innerHTML = '<polygon points="5 3 19 12 5 21 5 3"/>';
    } else {
        icon.innerHTML = '<rect width="4" height="16" x="6" y="4"/><rect width="4" height="16" x="14" y="4"/>';
    }
}

function formatTime(seconds) {
    if (!seconds || isNaN(seconds) || !isFinite(seconds) || seconds < 0) return '00:00';
    const totalSecs = Math.floor(seconds);
    const hrs = Math.floor(totalSecs / 3600);
    const mins = Math.floor((totalSecs % 3600) / 60);
    const secs = totalSecs % 60;
    const pad = (n) => String(n).padStart(2, '0');
    if (hrs > 0) {
        return `${hrs}:${pad(mins)}:${pad(secs)}`;
    }
    return `${pad(mins)}:${pad(secs)}`;
}

function seekCinemaRelative(sec) {
    const video = getCinemaVideoElement();
    const dur = (plyrInstance && typeof plyrInstance.duration === 'number' && isFinite(plyrInstance.duration)) ? plyrInstance.duration : (video && isFinite(video.duration) ? video.duration : 0);
    const cur = (plyrInstance && typeof plyrInstance.currentTime === 'number' && !isNaN(plyrInstance.currentTime)) ? plyrInstance.currentTime : (video ? (video.currentTime || 0) : 0);
    const target = Math.max(0, Math.min(dur || Infinity, cur + sec));
    if (plyrInstance) {
        try { plyrInstance.currentTime = target; } catch { }
    }
    if (video) {
        try { video.currentTime = target; } catch { }
    }
    if (sec > 0) {
        triggerSeekRipple('right');
    } else {
        triggerSeekRipple('left');
    }
    updateUnifiedPlayerTimeline();
}

function handleTimelineSeek(e) {
    const video = getCinemaVideoElement();
    const wrap = document.getElementById('playerTimelineWrap');
    if (!wrap) return;
    const dur = (plyrInstance && typeof plyrInstance.duration === 'number' && isFinite(plyrInstance.duration) && plyrInstance.duration > 0)
        ? plyrInstance.duration
        : (video && isFinite(video.duration) && video.duration > 0 ? video.duration : 0);
    if (!dur || dur <= 0) return;
    const rect = wrap.getBoundingClientRect();
    const pos = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const target = pos * dur;
    if (plyrInstance) {
        try { plyrInstance.currentTime = target; } catch { }
    }
    if (video) {
        try { video.currentTime = target; } catch { }
    }
    updateUnifiedPlayerTimeline();
}

function handleTimelineHover(e) {
    const video = getCinemaVideoElement();
    const wrap = document.getElementById('playerTimelineWrap');
    const tooltip = document.getElementById('playerTimeTooltip');
    if (!wrap || !tooltip) return;
    const dur = (plyrInstance && typeof plyrInstance.duration === 'number' && isFinite(plyrInstance.duration) && plyrInstance.duration > 0)
        ? plyrInstance.duration
        : (video && isFinite(video.duration) && video.duration > 0 ? video.duration : 0);
    if (!dur || dur <= 0) {
        tooltip.style.display = 'none';
        return;
    }
    const rect = wrap.getBoundingClientRect();
    const pos = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const hoverSec = pos * dur;
    tooltip.textContent = formatTime(hoverSec);
    tooltip.style.left = `${pos * 100}%`;
    tooltip.style.display = 'block';
}

function hideTimelineHover() {
    const tooltip = document.getElementById('playerTimeTooltip');
    if (tooltip) tooltip.style.display = 'none';
}

function setCinemaVolume(val) {
    const video = getCinemaVideoElement();
    if (!video) return;
    const v = parseFloat(val);
    video.volume = v;
    video.muted = (v <= 0);
    video.defaultMuted = (v <= 0);
    if (v > 0) video.removeAttribute('muted');
    if (plyrInstance) {
        try { plyrInstance.volume = v; plyrInstance.muted = (v <= 0); } catch { }
    }
    updateVolumeIcon();
}

function toggleCinemaMute() {
    const video = getCinemaVideoElement();
    if (!video) return;
    const nextMuted = !video.muted;
    video.muted = nextMuted;
    video.defaultMuted = nextMuted;
    if (!nextMuted) {
        video.removeAttribute('muted');
        if (!video.volume || video.volume <= 0.05) video.volume = 1;
    }
    if (plyrInstance) {
        try {
            plyrInstance.muted = nextMuted;
            if (!nextMuted && (!plyrInstance.volume || plyrInstance.volume <= 0.05)) plyrInstance.volume = 1;
        } catch { }
    }
    const slider = document.getElementById('playerVolumeSlider');
    if (slider) slider.value = video.muted ? 0 : (video.volume || 1);
    updateVolumeIcon();
}

function updateVolumeIcon() {
    const video = getCinemaVideoElement();
    const icon = document.getElementById('muteIcon');
    if (!icon || !video) return;
    if (video.muted || video.volume === 0) {
        icon.innerHTML = '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" x2="17" y1="9" y2="15"/><line x1="17" x2="23" y1="9" y2="15"/>';
    } else if (video.volume < 0.5) {
        icon.innerHTML = '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>';
    } else {
        icon.innerHTML = '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>';
    }
}

function setPlayerSpeed(spd) {
    const video = getCinemaVideoElement();
    if (video) video.playbackRate = spd;
    if (plyrInstance) plyrInstance.speed = spd;
    safeText('settingsValSpeed', `${spd}x`);
    const opts = document.querySelectorAll('#settingsSpeedOptions .settings-opt-item');
    opts.forEach(btn => {
        if (btn.textContent.includes(`${spd}x`)) {
            btn.classList.add('active');
            btn.innerHTML = `${spd}x ${spd === 1.0 ? '(Normal) ' : ''}✓`;
        } else {
            btn.classList.remove('active');
            btn.textContent = btn.textContent.replace(' ✓', '');
        }
    });
    showToast(`Speed set to ${spd}x`);
}

function updateUnifiedPlayerTimeline() {
    const video = getCinemaVideoElement();
    const cur = (plyrInstance && typeof plyrInstance.currentTime === 'number' && !isNaN(plyrInstance.currentTime))
        ? plyrInstance.currentTime
        : (video && typeof video.currentTime === 'number' ? video.currentTime : 0);
    let dur = (plyrInstance && typeof plyrInstance.duration === 'number' && !isNaN(plyrInstance.duration) && plyrInstance.duration > 0 && isFinite(plyrInstance.duration))
        ? plyrInstance.duration
        : (video && typeof video.duration === 'number' && isFinite(video.duration) && video.duration > 0 ? video.duration : 0);
    if (!dur && cur > 0 && typeof window._fallbackDurationSec === 'number' && window._fallbackDurationSec > 0) {
        dur = window._fallbackDurationSec;
    }

    safeText('playerCurrentTime', formatTime(cur));
    safeText('playerDuration', formatTime(dur));

    const progressEl = document.getElementById('playerProgressCurrent');
    if (progressEl) {
        const pct = (dur > 0) ? Math.min(100, Math.max(0, (cur / dur) * 100)) : 0;
        progressEl.style.width = `${pct}%`;
    }

    const bufferEl = document.getElementById('playerProgressBuffer');
    if (bufferEl) {
        let bufEnd = 0;
        if (plyrInstance && typeof plyrInstance.buffered === 'number') {
            bufEnd = plyrInstance.buffered * (dur || 1);
        } else if (video && video.buffered && video.buffered.length > 0) {
            try {
                bufEnd = video.buffered.end(video.buffered.length - 1);
            } catch { }
        }
        const bufPct = (dur > 0) ? Math.min(100, Math.max(0, (bufEnd / dur) * 100)) : 0;
        bufferEl.style.width = `${bufPct}%`;
    }
}

// ─── MID-PLAYBACK STALL AUTO-FAILOVER WATCHDOG ───────────────────────────────
function setupPlaybackWatchdog(video) {
    if (!video || video._watchdogInitialized) return;
    video._watchdogInitialized = true;

    const clearStallTimer = () => {
        if (_playbackStallTimer) {
            clearTimeout(_playbackStallTimer);
            _playbackStallTimer = null;
        }
    };

    video.addEventListener('timeupdate', () => {
        if (video.currentTime > _lastObservedTime) {
            _lastObservedTime = video.currentTime;
            clearStallTimer();
        }
        updateUnifiedPlayerTimeline();
    });
    video.addEventListener('loadedmetadata', () => {
        clearStallTimer();
        updateUnifiedPlayerTimeline();
    });
    video.addEventListener('canplay', () => {
        clearStallTimer();
        hideBuffering();
        if (video.paused) {
            ensurePlaybackStarted(0);
        }
    });
    video.addEventListener('loadeddata', () => {
        clearStallTimer();
        hideBuffering();
        if (video.paused && (video.readyState >= 2 || (video.buffered && video.buffered.length > 0))) {
            ensurePlaybackStarted(0);
        }
    });
    video.addEventListener('durationchange', updateUnifiedPlayerTimeline);
    video.addEventListener('progress', () => {
        updateUnifiedPlayerTimeline();
        if (video.paused && (video.readyState >= 2 || (video.buffered && video.buffered.length > 0))) {
            hideBuffering();
            ensurePlaybackStarted(0);
        }
    });

    video.addEventListener('play', () => {
        updatePlayPauseIcon();
        resetInPlayerInactivityTimer();
        if (typeof AdEngine !== 'undefined') AdEngine.hidePauseSmartlink(false);
    });
    video.addEventListener('pause', () => {
        updatePlayPauseIcon();
        resetInPlayerInactivityTimer();
        const pre = document.getElementById('cinemaPrerollOverlay');
        const preVisible = pre && pre.style.display !== 'none';
        if (!video.ended && !video.seeking && video.currentTime > 2 && !preVisible && typeof AdEngine !== 'undefined') {
            AdEngine.showPauseSmartlink();
        }
    });

    // Video buffering events: show buffering indicator with 1-tap fast switch
    video.addEventListener('waiting', () => {
        showBuffering('Buffering stream…');
        const actions = document.getElementById('videoBufferingActions');
        if (actions) {
            setTimeout(() => {
                if (video.readyState < 3 && !video.paused) {
                    actions.style.display = 'flex';
                }
            }, 2500);
            setTimeout(() => {
                if (video.readyState < 3 && !video.paused) {
                    // Show fast retry or switch options if buffering takes longer than 6s, but DO NOT auto-force switch
                    actions.style.display = 'flex';
                }
            }, 6000);
        }
    });
    video.addEventListener('stalled', () => {
        showBuffering('Connecting to high-speed stream…');
        const actions = document.getElementById('videoBufferingActions');
        if (actions) actions.style.display = 'flex';
    });
    video.addEventListener('playing', () => {
        hideBuffering();
    });

    video.addEventListener('error', () => {
        if (!video.error || video.error.code === 1) return;
        if (hlsInstance || (currentPlayingSubjectId && String(currentPlayingSubjectId).startsWith('sport_'))) return;
        console.warn('[MovieVerse] Video stream error:', video.error.code);
        if (currentSelectedServer === 'direct' && currentPlayingStream) {
            showBuffering('Reconnecting S1 Direct stream…');
            const resumeSec = Math.floor(video.currentTime || _lastObservedTime || 0);
            setTimeout(() => {
                _resolveAndReplayFreshStream(resumeSec);
            }, 1000);
        }
    });
}

// Auto-hide HUD on inactivity
function resetInPlayerInactivityTimer() {
    const stage = document.getElementById('videoStage');
    if (!stage) return;
    stage.classList.remove('hud-hidden');
    stage.classList.remove('hide-cursor');

    if (_inactivityTimer) clearTimeout(_inactivityTimer);

    const video = getCinemaVideoElement();
    const isPlaying = video && !video.paused && !video.ended;
    const settingsOpen = document.getElementById('playerUnifiedSettingsMenu')?.classList.contains('open');

    // Only auto-hide while playing and when settings menu isn't open
    if (isPlaying && !settingsOpen) {
        _inactivityTimer = setTimeout(() => {
            const videoCheck = getCinemaVideoElement();
            const stillPlaying = videoCheck && !videoCheck.paused;
            const settingsStillOpen = document.getElementById('playerUnifiedSettingsMenu')?.classList.contains('open');
            if (stillPlaying && !settingsStillOpen) {
                stage.classList.add('hud-hidden');
                stage.classList.add('hide-cursor');
            }
        }, 3500);
    }
}

// Bind inactivity listeners to videoStage
function initInPlayerInactivity() {
    const stage = document.getElementById('videoStage');
    if (!stage || stage._inactivityBound) return;
    stage._inactivityBound = true;
    ['mousemove', 'mousedown', 'touchstart', 'touchmove', 'keydown'].forEach(evt => {
        stage.addEventListener(evt, resetInPlayerInactivityTimer, { passive: true });
    });
}

// ─── SWITCHING SERVERS IN THE UNIFIED PLAYER ─────────────────────────────────
function updatePlayerServerSelect() {
    renderSettingsServerList(_testedServersList, currentSelectedServer);
    renderPlayerServerPills();
}

function renderPlayerServerPills() {
    const wrap = document.getElementById('playerServerPills');
    const inPlayerBar = document.getElementById('inPlayerLiveServerBar');

    const servers = (Array.isArray(_testedServersList) && _testedServersList.length > 0)
        ? _testedServersList
        : [{ id: 'direct', name: '⚡ S1 Direct', status: 'healthy', type: 'direct' }];
    const activeId = currentSelectedServer || 'direct';

    if (wrap) {
        wrap.innerHTML = servers.map(s => {
            const isAct = s.id === activeId;
            const safeLabel = escapeHtml(s.name || s.id);
            const safeId = escapeHtml(s.id);
            return `
                <button type="button" class="server-pill-tab ${isAct ? 'active' : ''} ${s.status === 'down' ? 'is-down' : ''}" onclick="changePlayerServer('${safeId}')" title="${safeLabel}">
                    ${isAct ? '<span class="server-pill-active-dot"></span>' : ''}
                    <span>${safeLabel}</span>
                </button>
            `;
        }).join('');
    }

    if (inPlayerBar) {
        if (isLiveSportPlayback() || servers.length > 1) {
            inPlayerBar.style.display = 'flex';
            inPlayerBar.innerHTML = servers.map(s => {
                const isAct = s.id === activeId;
                const isDown = s.status === 'down';
                const safeLabel = escapeHtml(s.name || s.id);
                const safeId = escapeHtml(s.id);
                return `<button type="button" class="in-player-live-pill ${isAct ? 'active' : ''} ${isDown ? 'is-down' : ''}" onclick="changePlayerServer('${safeId}', true)" title="${safeLabel}">${isAct ? '✓ ' : (isDown ? '✕ ' : '')}${safeLabel}</button>`;
            }).join('');
        } else {
            inPlayerBar.style.display = 'none';
            inPlayerBar.innerHTML = '';
        }
    }
}

function changePlayerServer(serverId, isManual = false) {
    hideBuffering();
    if (isManual) {
        _liveFailedServerIds.delete(serverId);
        const manualItem = (_testedServersList || []).find(s => s.id === serverId);
        if (manualItem) manualItem.status = 'healthy';
    }
    const video = getCinemaVideoElement();
    const iframe = document.getElementById('cinemaIframe');
    const plyrEl = document.querySelector('#videoStage .plyr');
    const stage = document.getElementById('videoStage');
    const serverBadge = document.getElementById('inPlayerServerBadge');
    const customControls = document.getElementById('cinemaPlayerControls');

    const curTime = (plyrInstance ? plyrInstance.currentTime : (video ? video.currentTime : 0)) || _lastObservedTime || 0;
    const resumeSec = Math.floor(curTime);

    currentSelectedServer = serverId;

    if (serverId === 'direct') {
        if (!activeStreamList || activeStreamList.length === 0) {
            showBuffering('Connecting to S1 Direct 1080p stream…');
            const dPath = (activeMediaMeta && activeMediaMeta.detail_path) || '';
            clientResolveDirectStreams(currentPlayingSubjectId, currentSeason, currentEpisode, dPath).then(resolved => {
                hideBuffering();
                if (resolved && resolved.length > 0) {
                    activeStreamList = resolved;
                    const playable = activeStreamList.filter(s => s.format !== 'DASH' && !s.url.includes('.mpd'));
                    currentPlayingStream = playable.find(s => (s.quality === '1080p' || s.quality === '720p') && (!s.codec || s.codec.toLowerCase().includes('h264')))
                        || playable.find(s => s.quality === '1080p')
                        || playable.find(s => s.quality === '720p')
                        || (playable.length > 0 ? playable[0] : activeStreamList[0]);
                    changePlayerServer('direct');
                } else {
                    showToast('S1 Direct stream connecting… please wait', 'info');
                }
            }).catch(() => hideBuffering());
            return;
        }
        if (stage) stage.classList.remove('is-iframe-mode');
        if (iframe) {
            iframe.src = 'about:blank';
            iframe.style.display = 'none';
        }
        if (plyrEl) plyrEl.style.display = '';
        if (video) video.style.display = 'block';
        if (customControls) customControls.style.display = 'flex';
        const s1Entry = (_testedServersList || []).find(s => s.id === 'direct');
        if (s1Entry && s1Entry.stream_meta) {
            currentPlayingStream = s1Entry.stream_meta;
        }
        const s1Label = (s1Entry && s1Entry.name) ? s1Entry.name : '⚡ S1 Direct';
        if (serverBadge) {
            serverBadge.textContent = `${s1Label} ▾`;
            serverBadge.className = 'in-player-badge badge-server in-player-server-btn';
        }
        safeText('settingsValServer', s1Label);

        if (currentPlayingStream) {
            tryDirectThenProxy(currentPlayingStream, activeMediaMeta?.title, resumeSec);
        } else if (video) {
            if (resumeSec > 0) video.currentTime = resumeSec;
            video.play().catch(() => { });
        }
        showToast(`Switched to ${s1Label}`);
        renderSettingsServerList(_testedServersList, 'direct');
        renderInPlayerServerDropdown();
        renderPlayerServerPills();
        return;
    }

    // Switch to a fallback server (iframe-based embed)
    const targetServer = (activeFallbackServers || []).find(s => s.id === serverId) ||
        (_testedServersList || []).find(s => s.id === serverId);

    if (!targetServer) {
        showToast('Server not found', 'error');
        return;
    }

    if (targetServer.type === 'direct' && targetServer.stream_meta) {
        if (stage) stage.classList.remove('is-iframe-mode');
        if (iframe) { iframe.src = 'about:blank'; iframe.style.display = 'none'; }
        if (plyrEl) plyrEl.style.display = '';
        if (video) video.style.display = 'block';
        if (customControls) customControls.style.display = 'flex';
        currentPlayingStream = targetServer.stream_meta;
        if (serverBadge) {
            serverBadge.textContent = `${targetServer.name} ▾`;
            serverBadge.className = 'in-player-badge badge-server in-player-server-btn';
        }
        safeText('settingsValServer', targetServer.name);
        tryDirectThenProxy(targetServer.stream_meta, activeMediaMeta?.title, resumeSec);
        showToast(`Switched to ${targetServer.name}`);
        renderSettingsServerList(_testedServersList, targetServer.id);
        renderInPlayerServerDropdown();
        renderPlayerServerPills();
        return;
    }

    if (hlsInstance) {
        try { hlsInstance.destroy(); } catch { }
        hlsInstance = null;
    }
    if (video) {
        try { video.pause(); } catch { }
        video.style.display = 'none';
    }
    if (plyrEl) plyrEl.style.display = 'none';

    // Add iframe mode class — CSS hides video/plyr/buffering/seek-ripple elements
    // The player container, top bar, and server-switch controls remain fully visible.
    const loadingStateEl = document.getElementById('playerLoadingState');
    if (loadingStateEl) loadingStateEl.style.display = 'none';
    if (stage) stage.classList.add('is-iframe-mode');
    if (iframe) {
        iframe.style.display = 'block';
        let serverUrl = targetServer.url;
        if (resumeSec > 5) {
            if (serverUrl.includes('vidlink.pro')) {
                serverUrl += (serverUrl.includes('?') ? '&' : '?') + `startTime=${resumeSec}`;
            } else if (serverUrl.includes('autoembed') || serverUrl.includes('embed.su')) {
                serverUrl += `#t=${resumeSec}`;
            }
        }
        iframe.src = serverUrl;

        // Auto-switch to next server if current server fails to load or times out
        clearTimeout(window._iframeFallbackTimeout);
        window._iframeFallbackTimeout = setTimeout(() => {
            const fbList = (activeFallbackServers && activeFallbackServers.length > 0) ? activeFallbackServers : (_testedServersList || []);
            const curIdx = fbList.findIndex(s => s.id === serverId);
            if (curIdx >= 0 && curIdx + 1 < fbList.length) {
                const nextSrv = fbList[curIdx + 1];
                if (nextSrv && nextSrv.id !== 'direct') {
                    showToast(`Server busy. Auto-switching to ${nextSrv.name}…`, 'info');
                    changePlayerServer(nextSrv.id);
                }
            }
        }, 12000);

        iframe.onload = () => {
            clearTimeout(window._iframeFallbackTimeout);
        };
    }

    // In iframe mode, hide custom controls so embed players have full native interactive controls
    if (customControls) customControls.style.display = 'none';

    const shortName = targetServer.name.replace('Server ', 'S').replace(' (', ' – ').replace(')', '');
    if (serverBadge) {
        serverBadge.textContent = `☁ ${shortName} ▾`;
        serverBadge.className = 'in-player-badge badge-server in-player-server-btn';
    }
    safeText('settingsValServer', shortName);
    safeText('playerQualityTag', 'Cloud HD');
    safeText('playerMediaSub', `${targetServer.name} • Embedded`);

    renderSettingsServerList(_testedServersList, targetServer.id);
    renderInPlayerServerDropdown();
    renderPlayerServerPills();
    showToast(`Switched to ${targetServer.name} (resuming at ${formatTime(resumeSec)})`);
    renderPlayerSeriesRibbon();
}

// ─── CINEMA PLAYER MODAL ─────────────────────────────────────────────────────
function playInCinemaModal(encodedStream, seekToTime = 0, fallbackServer = null) {
    let stream = null;
    if (encodedStream) {
        try { stream = JSON.parse(decodeURIComponent(encodedStream)); } catch { }
    }
    currentPlayingStream = stream;

    const modal = document.getElementById('playerModal');
    const video = getCinemaVideoElement();
    applyPictureEnhance();
    const iframe = document.getElementById('cinemaIframe');
    const plyrEl = document.querySelector('#videoStage .plyr');

    const baseTitle = (activeMediaMeta && activeMediaMeta.title) ? activeMediaMeta.title : 'MovieBox Stream';
    const isStrictSeries = Boolean(
        activeMediaMeta && (activeMediaMeta.type === 'Series' || activeMediaMeta.type === 'TV Series' || activeMediaMeta.subject_type === 2)
    );
    if (!isStrictSeries) {
        currentSeason = 0;
        currentEpisode = 0;
    }
    const isSeries = isStrictSeries;
    const epSuffix = (isSeries && currentEpisode > 0) ? ` • S${currentSeason || 1} E${currentEpisode}` : '';
    const titleText = `${baseTitle}${epSuffix}`;
    safeText('playerMediaTitle', titleText);
    safeText('inPlayerTitle', titleText);

    // Ambient glow backlight
    const poster = activeMediaMeta ? activeMediaMeta.cover : null;
    const glow = document.getElementById('playerAmbientGlow');
    if (glow) {
        if (poster) {
            glow.style.backgroundImage = `url('${poster}')`;
            glow.style.opacity = '0.55';
        } else {
            glow.style.opacity = '0';
        }
    }

    // Episode buttons - STRICTLY hidden for movies
    const nextEpBtn = document.getElementById('playerNextEpBtn');
    const epDrawerBtn = document.getElementById('inPlayerEpisodesBtn');
    const bottomEpBtn = document.getElementById('bottomEpisodesBtn');
    const bottomNextBtn = document.getElementById('bottomNextEpBtn');

    if (isSeries && currentEpisode > 0) {
        if (epDrawerBtn) epDrawerBtn.style.display = 'inline-flex';
        if (bottomEpBtn) bottomEpBtn.style.display = 'inline-flex';
        if (nextEpBtn) {
            nextEpBtn.style.display = 'inline-flex';
            nextEpBtn.textContent = `Next Ep ${currentEpisode + 1} →`;
        }
        if (bottomNextBtn) bottomNextBtn.style.display = 'inline-flex';
    } else {
        if (epDrawerBtn) epDrawerBtn.style.display = 'none';
        if (bottomEpBtn) bottomEpBtn.style.display = 'none';
        if (nextEpBtn) nextEpBtn.style.display = 'none';
        if (bottomNextBtn) bottomNextBtn.style.display = 'none';
    }

    initInPlayerInactivity();
    if (video) setupPlaybackWatchdog(video);
    closeMiniPlayer();

    // Check if we should play via fallback server or direct stream
    if (fallbackServer || (!stream && activeFallbackServers && activeFallbackServers.length > 0)) {
        const srv = fallbackServer || activeFallbackServers[0];
        currentSelectedServer = srv.id;
        changePlayerServer(srv.id);

        modal.style.display = '';
        modal.classList.add('active');
        document.body.style.overflow = 'hidden';
        renderPlayerSeriesRibbon();

        // Populate audio dubs & server options for fallback server
        const dubsToUse = (currentTitleDubs && currentTitleDubs.length > 0) ? currentTitleDubs : (activeDubsList || []);
        renderSettingsAudioList(dubsToUse);
        renderInPlayerAudioPopover();
        renderSettingsServerList(_testedServersList, srv.id);
        renderInPlayerServerDropdown();
        renderPlayerServerPills();

        // Trigger pre-roll ad overlay if eligible
        if (typeof AdEngine !== 'undefined') {
            AdEngine.runPrerollIfEligible(() => { });
        }
        return;
    }

    // Playing direct stream (UI sync only; tryDirectThenProxy below loads the source once)
    currentSelectedServer = 'direct';
    const _srvBadgeEl = document.getElementById('inPlayerServerBadge');
    const _s1Meta = (_testedServersList || []).find(s => s.id === 'direct');
    const _s1Lbl = (_s1Meta && _s1Meta.name) ? _s1Meta.name : '⚡ S1 Direct';
    if (_srvBadgeEl) {
        _srvBadgeEl.textContent = `${_s1Lbl} ▾`;
        _srvBadgeEl.className = 'in-player-badge badge-server in-player-server-btn';
    }
    safeText('settingsValServer', _s1Lbl);
    renderSettingsServerList(_testedServersList, 'direct');
    renderInPlayerServerDropdown();
    renderPlayerServerPills();

    const stage = document.getElementById('videoStage');
    if (stage) stage.classList.remove('is-iframe-mode');

    if (iframe) {
        iframe.src = 'about:blank';
        iframe.style.display = 'none';
    }
    if (plyrEl) plyrEl.style.display = '';
    if (video) video.style.display = 'block';

    const quickBar = document.getElementById('inPlayerQuickBar');
    if (quickBar) quickBar.style.display = 'flex';
    const qualityBadge = document.getElementById('inPlayerQualityBadge');
    if (qualityBadge) qualityBadge.style.display = '';
    const dubBadge = document.getElementById('inPlayerDubBadge');
    if (dubBadge) dubBadge.style.display = '';

    safeText('playerQualityTag', stream ? (stream.quality || '1080p') : '1080p');
    safeText('playerMediaSub', stream ? `${stream.format || 'MP4'} • ${stream.codec || 'H.264'}` : 'Direct MP4');
    safeText('playerSizeStat', (stream && stream.size_mb > 0) ? `${stream.size_mb} MB` : 'DASH Adaptive');
    safeText('playerCodecStat', stream ? (stream.codec || 'H.264/AAC') : 'H.264');
    safeAttr('playerExternalLink', 'href', stream ? stream.url : '#');

    // Populate Quality selector - show playable MP4 streams
    const qualitySelect = document.getElementById('playerQualitySelect');
    const playableStreams = (activeStreamList || []).filter(s => s && s.format !== 'DASH' && !s.url.includes('.mpd'));
    const listToRender = playableStreams.length > 0 ? playableStreams : activeStreamList;
    qualitySelect.innerHTML = listToRender.map(s =>
        `<option value="${encodeURIComponent(JSON.stringify(s))}" ${stream && s.url === stream.url ? 'selected' : ''}>${s.quality} (${s.format})</option>`
    ).join('');

    // Synchronize In-Player Top HUD & Badges
    safeText('inPlayerTitle', titleText);
    // Determine current dub name accurately — match by subject_id OR use the stream source language
    const dubsToUse = (currentTitleDubs && currentTitleDubs.length > 0) ? currentTitleDubs : (activeDubsList || []);
    const currentDubObj = (dubsToUse && dubsToUse.find(d => d.subject_id === currentPlayingSubjectId)) || null;
    let currentDubName;
    if (currentDubObj) {
        currentDubName = currentDubObj.lang_name || currentDubObj.language || 'Audio Dub';
    } else if (dubsToUse && dubsToUse.length > 0) {
        // Likely playing original audio — label it from the detail metadata language
        const origLang = (activeMediaMeta && activeMediaMeta.language) ? activeMediaMeta.language : 'Original';
        currentDubName = origLang;
    } else {
        currentDubName = 'Original Audio';
    }
    safeText('inPlayerDubBadge', currentDubName);
    safeText('inPlayerQualityBadge', stream ? (stream.quality || '1080p FHD') : '1080p FHD');
    safeText('inPlayerCurrentAudioText', `Audio: ${currentDubName}`);
    safeText('inPlayerCurrentQualityText', `Quality: ${stream ? (stream.quality || '1080p FHD') : '1080p FHD'}`);
    safeText('inPlayerCurrentServerText', `Server: ${currentSelectedServer === 'direct' ? 'MovieBox Direct' : 'Cloud Server'}`);

    // Synchronize Unified Settings Menu (Gear Icon)
    renderSettingsQualityList(listToRender, stream);
    renderSettingsAudioList(dubsToUse);
    safeText('settingsValAudio', currentDubName);
    safeText('settingsValQuality', stream ? (stream.quality || '1080p FHD') : '1080p FHD');

    // Populate In-Player Audio Popover List (Works inside Fullscreen!)
    renderInPlayerAudioPopover();

    // Populate In-Player Quality Popover List (Works inside Fullscreen!)
    const inPlayerQualityList = document.getElementById('inPlayerQualityList');
    if (inPlayerQualityList) {
        inPlayerQualityList.innerHTML = listToRender.map(s => {
            const isSel = Boolean(stream && s.url === stream.url);
            return `<button class="popover-item ${isSel ? 'active' : ''}" onclick="selectInPlayerQuality('${encodeURIComponent(JSON.stringify(s))}', '${s.quality}')">
                <span>${s.quality} (${s.format})</span>
                ${isSel ? '<span>✓</span>' : ''}
            </button>`;
        }).join('');
    }

    // Populate captions, auto-select English, and setup default track
    const captionSelect = document.getElementById('playerCaptionSelect');
    const subSyncGroup = document.getElementById('subSyncGroup');
    currentSubtitleSyncOffset = 0;
    const subSyncLabel = document.getElementById('subSyncLabel');
    if (subSyncLabel) subSyncLabel.textContent = '0.0s';
    const inPlayerSubSyncVal = document.getElementById('inPlayerSubSyncVal');
    if (inPlayerSubSyncVal) inPlayerSubSyncVal.textContent = '0.0s';

    if (video && video.querySelectorAll) {
        video.querySelectorAll('track').forEach(t => t.remove());
    }

    let defaultIndex = -1;
    if (activeCaptionList && activeCaptionList.length > 0) {
        if (subSyncGroup) subSyncGroup.style.display = 'flex';
        // Auto-detect English subtitle or default to first
        const englishIndex = activeCaptionList.findIndex(c => (c.language || '').toLowerCase().includes('eng'));
        defaultIndex = englishIndex >= 0 ? englishIndex : 0;
        const selectedSub = activeCaptionList[defaultIndex];
        currentSelectedCaption = selectedSub ? selectedSub.url : '';

        captionSelect.innerHTML = '<option value="">Subtitles Off</option>' +
            activeCaptionList.map((c, idx) => `<option value="${c.url}" ${idx === defaultIndex ? 'selected' : ''}>${escapeHtml(c.language || 'Unknown')}</option>`).join('');

        const subLabel = selectedSub ? (selectedSub.language || 'English') : 'Off';
        safeText('settingsValSubs', subLabel);
        renderSettingsSubsList(activeCaptionList);

        if (selectedSub) {
            changePlayerSubtitle(selectedSub.url);
        }
    } else {
        if (subSyncGroup) subSyncGroup.style.display = 'none';
        captionSelect.innerHTML = '<option value="">Searching Subtitles…</option>';
        safeText('inPlayerCurrentSubText', 'Subtitles: Off');
        safeText('settingsValSubs', 'Off');
        renderSettingsSubsList([]);
        // Auto-detect and fetch matching subtitles online seamlessly
        autoDetectAndApplySubtitle();
    }

    // Populate In-Player Subtitles Popover List
    const inPlayerSubList = document.getElementById('inPlayerSubList');
    if (inPlayerSubList) {
        let subHtml = `<button class="popover-item ${defaultIndex < 0 ? 'active' : ''}" onclick="selectInPlayerSub('', 'Off')"><span>Subtitles Off</span></button>`;
        if (activeCaptionList && activeCaptionList.length > 0) {
            subHtml += activeCaptionList.map((c, idx) => {
                const isSel = idx === defaultIndex;
                const lang = c.language || 'English';
                return `<button class="popover-item ${isSel ? 'active' : ''}" onclick="selectInPlayerSub('${c.url}', '${escapeHtml(lang)}')">
                    <span>${escapeHtml(lang)}</span>
                    ${isSel ? '<span>✓</span>' : ''}
                </button>`;
            }).join('');
        }
        inPlayerSubList.innerHTML = subHtml;
    }

    // Populate In-Player Servers Popover List
    const inPlayerServerList = document.getElementById('inPlayerServerList');
    if (inPlayerServerList) {
        let srvHtml = `<button class="popover-item ${currentSelectedServer === 'direct' ? 'active' : ''}" onclick="selectInPlayerServer('direct', 'MovieBox Direct')">
            <span>Server 1 (Direct 1080p)</span>
            ${currentSelectedServer === 'direct' ? '<span>✓</span>' : ''}
        </button>`;
        if (activeFallbackServers && activeFallbackServers.length > 0) {
            srvHtml += activeFallbackServers.map(s => {
                const isSel = currentSelectedServer === s.id;
                return `<button class="popover-item ${isSel ? 'active' : ''}" onclick="selectInPlayerServer('${s.id}', '${escapeHtml(s.name)}')">
                    <span>${escapeHtml(s.name)}</span>
                    ${isSel ? '<span>✓</span>' : ''}
                </button>`;
            }).join('');
        }
        inPlayerServerList.innerHTML = srvHtml;
    }

    // Configure External / Download links with clean, sanitized filename (NEVER raw UUID)
    const cleanTitle = (titleText || 'Movie').replace(/[^a-zA-Z0-9_\-]/g, '_').replace(/_+/g, '_').trim();
    const safeQuality = stream ? (stream.quality || '1080p') : '1080p';
    const cleanFilename = `${cleanTitle}_(${safeQuality}).mp4`;
    const safeDownloadUrl = stream ? `/api/proxy/stream?url=${encodeURIComponent(stream.url)}&referer=${encodeURIComponent(stream.headers?.Referer || '')}&download=true&filename=${encodeURIComponent(cleanFilename)}` : '#';
    safeAttr('playerExternalLink', 'href', safeDownloadUrl);
    safeAttr('playerExternalLink', 'download', cleanFilename);

    // Toggle Legacy In-Player Episodes Drawer Button
    const legacyEpDrawerBtn = document.getElementById('playerEpisodesDrawerBtn');
    if (legacyEpDrawerBtn) {
        legacyEpDrawerBtn.style.display = (currentEpisode > 0 || (activeMediaMeta && activeMediaMeta.type === 'Series')) ? 'inline-flex' : 'none';
    }

    // Set video source and load via unified player engine (HLS.js / Plyr / HTML5)
    // Uses tryDirectThenProxy: routes hakunaymatata via proxy, auto-refreshes on stall
    if (stream) {
        tryDirectThenProxy(stream, titleText, seekToTime);
    }

    modal.style.display = 'flex';
    modal.classList.add('active');
    document.body.style.overflow = 'hidden';

    // Smart Quick-Resume Prompt (Prime Video / Netflix UX)
    const continueList = getContinueWatching();
    const existingProgress = continueList.find(c => c.subject_id === currentPlayingSubjectId && (!c.season || c.season === currentSeason) && (!c.episode || c.episode === currentEpisode));
    const resumePrompt = document.getElementById('resumePromptBox');
    if (existingProgress && existingProgress.current_time > 20 && (!existingProgress.duration || existingProgress.current_time < existingProgress.duration * 0.92) && seekToTime <= 0) {
        pendingResumeTimestamp = existingProgress.current_time;
        if (resumePrompt) {
            const timeText = document.getElementById('resumeTimestampText');
            if (timeText) timeText.textContent = `at ${formatTime(existingProgress.current_time)}`;
            resumePrompt.style.display = 'flex';
            clearTimeout(resumePromptTimer);
            resumePromptTimer = setTimeout(() => {
                if (resumePrompt) resumePrompt.style.display = 'none';
            }, 8000);
        }
    } else {
        if (resumePrompt) resumePrompt.style.display = 'none';
    }

    // Start playback with browser autoplay policy resilience & AdEngine pre-roll
    const startPlayback = () => {
        if (!plyrInstance) return;
        const playPromise = plyrInstance.play();
        if (playPromise !== undefined) {
            playPromise.then(() => {
                hideBuffering();
                if (seekToTime > 0) {
                    setTimeout(() => { if (plyrInstance) plyrInstance.currentTime = seekToTime; }, 300);
                }
                // Ensure UI is synced after successful unmuted autoplay
                const slider = document.getElementById('playerVolumeSlider');
                const vid = getCinemaVideoElement();
                if (vid && !vid.muted && slider) slider.value = vid.volume || 1;
                updateVolumeIcon();
            }).catch(err => {
                console.warn('Autoplay prevented. Retrying muted:', err);
                plyrInstance.muted = true;
                const vid = getCinemaVideoElement();
                if (vid) vid.muted = true;
                // Sync slider to show muted state so user knows
                const slider = document.getElementById('playerVolumeSlider');
                if (slider) slider.value = 0;
                updateVolumeIcon();
                plyrInstance.play().then(() => {
                    hideBuffering();
                    showToast('🔇 Audio muted — tap screen to unmute', 'info');
                }).catch(() => {
                    hideBuffering();
                    showToast('Tap ▶ to start watching', 'info');
                });
            });
        }
    };

    // playInCinemaModal only reaches here after quickPlay already ran the ad — start immediately
    ensurePlaybackStarted(seekToTime);
    setTimeout(startPlayback, 60);
    if (video) {
        if (video.readyState >= 2 || (video.buffered && video.buffered.length > 0)) {
            startPlayback();
        } else {
            video.addEventListener('canplay', () => { startPlayback(); }, { once: true });
            video.addEventListener('loadeddata', () => { startPlayback(); }, { once: true });
        }
    }
    renderPlayerSeriesRibbon();
    renderPlayerServerPills();

    // Unmute & play on first user click/tap anywhere on the player stage
    const stageEl = document.getElementById('videoStage');
    if (stageEl && !stageEl.dataset.unmuteListenerBound) {
        stageEl.dataset.unmuteListenerBound = 'true';
        const _unmuteOnInteraction = () => {
            const vid = getCinemaVideoElement();
            if (vid && (vid.muted || vid.volume === 0)) {
                vid.muted = false;
                vid.defaultMuted = false;
                vid.removeAttribute('muted');
                if (plyrInstance) plyrInstance.muted = false;
                vid.volume = 1;
                if (plyrInstance) plyrInstance.volume = 1;
                const slider = document.getElementById('playerVolumeSlider');
                if (slider) slider.value = 1;
                updateVolumeIcon();
                showToast('🔊 Audio restored', 'success');
            }
            if (vid && vid.paused) {
                if (plyrInstance) plyrInstance.play().catch(() => { });
                else vid.play().catch(() => { });
            }
            stageEl.removeEventListener('click', _unmuteOnInteraction);
            stageEl.removeEventListener('touchstart', _unmuteOnInteraction);
        };
        stageEl.addEventListener('click', _unmuteOnInteraction);
        stageEl.addEventListener('touchstart', _unmuteOnInteraction, { passive: true });
    }

    // Netflix auto-hide cursor during playback
    if (stageEl && !stageEl.dataset.cursorBound) {
        stageEl.dataset.cursorBound = 'true';
        let curTimer = null;
        stageEl.addEventListener('mousemove', () => {
            stageEl.classList.remove('hide-cursor');
            clearTimeout(curTimer);
            curTimer = setTimeout(() => {
                if (plyrInstance && !plyrInstance.paused) {
                    stageEl.classList.add('hide-cursor');
                }
            }, 2500);
        });
    }

    showToast(`Streaming ${stream ? stream.quality || 'HD' : 'HD'} ${stream ? stream.format || 'MP4' : ''}`);
}

function changePlayerAudioDub(dubSubjectId) {
    if (!dubSubjectId) return;
    const dubsToUse = (currentTitleDubs && currentTitleDubs.length > 0) ? currentTitleDubs : activeDubsList;
    const dub = dubsToUse.find(d => String(d.subject_id) === String(dubSubjectId));
    const dubName = dub ? (dub.lang_name || dub.language || 'Audio Dub') : ((activeMediaMeta && activeMediaMeta.language) || 'Original');
    if (String(dubSubjectId) === String(currentPlayingSubjectId)) return; // Already playing this dub
    switchAudioDub(dubSubjectId, dubName);
}

function playNextEpisode() {
    if (currentEpisode <= 0) return;
    const nextEp = currentEpisode + 1;
    currentEpisode = nextEp;
    document.getElementById('resolverEpisodeInput').value = nextEp;
    showToast(`Loading Episode ${nextEp}…`);
    executeResolver().then(() => {
        if (activeStreamList.length > 0) playInCinemaModal(encodeURIComponent(JSON.stringify(activeStreamList[0])));
    });
}

function changePlaybackMode(mode) {
    currentPlaybackMode = mode;
    if (currentPlayingStream) {
        const t = plyrInstance ? plyrInstance.currentTime : 0;
        tryDirectThenProxy(currentPlayingStream, activeMediaMeta?.title, t);
        showToast(`Route: ${mode === 'proxy' ? 'Fast Proxy' : 'Direct CDN'}`);
    }
}

function changePlayerQuality(encodedStream) {
    if (!encodedStream) return;
    let stream;
    try { stream = JSON.parse(decodeURIComponent(encodedStream)); } catch { return; }
    const video = getCinemaVideoElement();
    const t = (plyrInstance && isFinite(plyrInstance.currentTime)) ? plyrInstance.currentTime
        : (video && isFinite(video.currentTime)) ? video.currentTime : 0;
    currentPlayingStream = stream;

    tryDirectThenProxy(stream, activeMediaMeta?.title, t);
    safeText('playerQualityTag', stream.quality || '1080p');
    safeText('inPlayerQualityBadge', stream.quality || '1080p');
    safeText('inPlayerCurrentQualityText', `Quality: ${stream.quality || '1080p'}`);
    safeText('settingsValQuality', stream.quality || '1080p');

    const playable = (activeStreamList || []).filter(s => s && s.format !== 'DASH' && !s.url.includes('.mpd'));
    const listToRender = playable.length > 0 ? playable : (activeStreamList || []);
    renderSettingsQualityList(listToRender, stream);

    showToast(`Quality switched: ${stream.quality || '1080p'}`);
}

// ─── BULLETPROOF SUBTITLE CUE OVERLAY RENDERER ──────────────────────────────
let _activeSubtitleTrack = null;

function attachSubtitleCueListener(textTrack) {
    if (!textTrack) return;
    _activeSubtitleTrack = textTrack;
    try {
        textTrack.mode = 'hidden'; // 'hidden' loads cues and triggers oncuechange reliably
    } catch { }

    const overlay = document.getElementById('cinemaSubtitleOverlay');
    if (!overlay) return;

    const renderActiveCues = () => {
        if (!textTrack || textTrack.mode === 'disabled' || !textTrack.activeCues || textTrack.activeCues.length === 0) {
            overlay.innerHTML = '';
            overlay.style.display = 'none';
            return;
        }
        const seenLines = new Set();
        const uniqueLines = [];
        for (let i = 0; i < textTrack.activeCues.length; i++) {
            const cue = textTrack.activeCues[i];
            if (cue && cue.text) {
                const clean = cue.text.replace(/<[^>]+>/g, '').trim();
                clean.split('\n').forEach(line => {
                    const l = line.trim();
                    if (l && !seenLines.has(l.toLowerCase())) {
                        seenLines.add(l.toLowerCase());
                        uniqueLines.push(l);
                    }
                });
            }
        }
        if (uniqueLines.length > 0) {
            overlay.innerHTML = `<div class="cinema-subtitle-text">${uniqueLines.map(l => escapeHtml(l)).join('<br>')}</div>`;
            overlay.style.display = 'flex';
        } else {
            overlay.innerHTML = '';
            overlay.style.display = 'none';
        }
    };

    textTrack.oncuechange = renderActiveCues;
    renderActiveCues();
}

function updateSubtitlesFromVideoTime() {
    const overlay = document.getElementById('cinemaSubtitleOverlay');
    if (!overlay || !_activeSubtitleTrack || _activeSubtitleTrack.mode === 'disabled') return;
    const cues = _activeSubtitleTrack.activeCues;
    if (!cues || cues.length === 0) {
        if (overlay.style.display !== 'none') {
            overlay.innerHTML = '';
            overlay.style.display = 'none';
        }
        return;
    }
    const seenLines = new Set();
    const uniqueLines = [];
    for (let i = 0; i < cues.length; i++) {
        const cue = cues[i];
        if (cue && cue.text) {
            const clean = cue.text.replace(/<[^>]+>/g, '').trim();
            clean.split('\n').forEach(line => {
                const l = line.trim();
                if (l && !seenLines.has(l.toLowerCase())) {
                    seenLines.add(l.toLowerCase());
                    uniqueLines.push(l);
                }
            });
        }
    }
    if (uniqueLines.length > 0) {
        const cueHtml = `<div class="cinema-subtitle-text">${uniqueLines.map(l => escapeHtml(l)).join('<br>')}</div>`;
        if (overlay.innerHTML !== cueHtml) {
            overlay.innerHTML = cueHtml;
            overlay.style.display = 'flex';
        }
    } else {
        if (overlay.style.display !== 'none') {
            overlay.innerHTML = '';
            overlay.style.display = 'none';
        }
    }
}

function changePlayerSubtitle(subUrl) {
    currentSelectedCaption = subUrl || '';
    renderSettingsSubsList(activeCaptionList);
    const video = getCinemaVideoElement();
    const overlay = document.getElementById('cinemaSubtitleOverlay');

    if (video && video.querySelectorAll) {
        video.querySelectorAll('track').forEach(t => {
            try { if (t.track) t.track.mode = 'disabled'; } catch { }
            t.remove();
        });
    }

    if (!subUrl) {
        if (hlsInstance) {
            try { hlsInstance.subtitleTrack = -1; } catch { }
        }
        _activeSubtitleTrack = null;
        if (overlay) {
            overlay.innerHTML = '';
            overlay.style.display = 'none';
        }
        if (plyrInstance) {
            try { plyrInstance.toggleCaptions(false); } catch { }
        }
        safeText('settingsValSubs', 'Off');
        safeText('inPlayerCurrentSubText', 'Subtitles: Off');
        showToast('Subtitles off');
        return;
    }

    const subObj = (activeCaptionList || []).find(c => c.url === subUrl);
    const lang = subObj ? (subObj.language || 'English') : 'Subtitle';
    const code = subObj ? (subObj.code || 'en') : 'en';
    const displayLabel = lang.replace('🌐 ', '').replace('📁 ', '').replace('(Online)', '').trim();

    safeText('settingsValSubs', displayLabel);
    safeText('inPlayerCurrentSubText', `Subtitles: ${displayLabel}`);

    if (subUrl.startsWith('hls://')) {
        const trackIdx = parseInt(subUrl.replace('hls://', ''), 10);
        if (hlsInstance && !isNaN(trackIdx)) {
            hlsInstance.subtitleTrack = trackIdx;
            showToast(`Subtitles active: ${displayLabel}`, 'success');
            return;
        }
    }

    const finalTrackUrl = (subUrl.startsWith('blob:') || subUrl.startsWith('/api/proxy/online-caption'))
        ? subUrl
        : `/api/proxy/caption?url=${encodeURIComponent(subUrl)}`;

    const track = document.createElement('track');
    track.kind = 'captions';
    track.label = displayLabel;
    track.srclang = code;
    track.src = finalTrackUrl;
    track.default = true;

    track.addEventListener('load', function () {
        if (this.track) {
            attachSubtitleCueListener(this.track);
        }
        if (plyrInstance) {
            try { plyrInstance.toggleCaptions(true); } catch { }
        }
    });

    if (video) {
        video.appendChild(track);
        // Force track mode to hidden so browser fetches WebVTT and fires oncuechange
        if (track.track) {
            attachSubtitleCueListener(track.track);
        }
    }

    if (plyrInstance) {
        try { plyrInstance.toggleCaptions(true); } catch { }
    }
    showToast(`Subtitles active: ${displayLabel}`, 'success');
}

function refreshInPlayerSubMenu(activeUrl) {
    const inPlayerSubList = document.getElementById('inPlayerSubList');
    if (!inPlayerSubList) return;
    let subHtml = `<button class="popover-item ${!activeUrl ? 'active' : ''}" onclick="selectInPlayerSub('', 'Off')"><span>Subtitles Off</span>${!activeUrl ? '<span>✓</span>' : ''}</button>`;
    if (activeCaptionList && activeCaptionList.length > 0) {
        subHtml += activeCaptionList.map(c => {
            const isSel = c.url === activeUrl;
            const lang = c.language || 'English';
            return `<button class="popover-item ${isSel ? 'active' : ''}" onclick="selectInPlayerSub('${c.url}', '${escapeHtml(lang)}')">
                <span>${escapeHtml(lang)}</span>
                ${isSel ? '<span>✓</span>' : ''}
            </button>`;
        }).join('');
    }
    inPlayerSubList.innerHTML = subHtml;
}

function handleLocalSubtitleUpload(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function (e) {
        let content = e.target.result;
        if (!content || !content.trim()) {
            showToast('Empty subtitle file', 'error');
            return;
        }
        // Convert SRT to WebVTT if needed
        content = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        if (!content.trim().startsWith('WEBVTT')) {
            content = "WEBVTT\n\n" + content.replace(/(\d{1,2}:\d{2}:\d{2}),(\d{1,3})/g, '$1.$2');
        }
        const blob = new Blob([content], { type: 'text/vtt; charset=utf-8' });
        const blobUrl = URL.createObjectURL(blob);
        const namePart = file.name.replace(/\.[^/.]+$/, "").slice(0, 20);
        const customItem = {
            id: 'custom_' + Date.now(),
            language: `📁 ${namePart}`,
            code: 'local',
            url: blobUrl,
            isCustom: true
        };
        activeCaptionList.unshift(customItem);
        changePlayerSubtitle(blobUrl);
        showToast(`Loaded local subtitle: ${file.name}`, 'success');
    };
    reader.onerror = function () {
        showToast('Failed to read subtitle file', 'error');
    };
    reader.readAsText(file);
    event.target.value = '';
}

// Auto-detect and fetch matching subtitles online WITHOUT opening any popup modal
async function autoDetectAndApplySubtitle(event) {
    if (event) event.stopPropagation();

    let title = (activeMediaMeta && activeMediaMeta.title) ? activeMediaMeta.title : (document.getElementById('playerMediaTitle')?.textContent || '');
    // Strip "• S1 E1", "[Hindi]", "(2022)", etc. so OpenSubtitles receives pure show title
    let cleanTitle = title.split('•')[0].split(' - ')[0].replace(/\[.*?\]|\(.*?\)/g, '').replace(/\bS\d+.*$/i, '').trim();
    if (!cleanTitle && activeMediaMeta?.title) {
        cleanTitle = activeMediaMeta.title.replace(/\[.*?\]|\(.*?\)/g, '').trim();
    }
    const year = activeMediaMeta?.release_date ? activeMediaMeta.release_date.slice(0, 4) : (activeMediaMeta?.year || '');
    const imdbId = (activeMediaMeta && activeMediaMeta.imdb_id) ? activeMediaMeta.imdb_id : '';
    const se = currentSeason || 0;
    const ep = currentEpisode || 0;
    const isSeries = Boolean(se > 0 || ep > 0 || (activeMediaMeta && (activeMediaMeta.type === 'Series' || activeMediaMeta.type === 'TV Series')));

    const epInfo = (isSeries && se > 0) ? ` S${se}E${ep || 1}` : '';
    showToast(`Searching online subtitles for ${cleanTitle}${epInfo}…`, 'info');

    const btn = document.getElementById('btnSearchOnlineSubs');
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '⏳ Searching Online…';
    }

    try {
        const url = `/api/subtitles/online?title=${encodeURIComponent(cleanTitle)}&year=${encodeURIComponent(year)}&imdb_id=${encodeURIComponent(imdbId)}&se=${se}&ep=${ep}&lang=all`;
        const res = await fetch(url).then(r => r.json());
        const subs = res.subtitles || [];

        if (!subs || subs.length === 0) {
            showToast(`No online subtitles found for "${cleanTitle}"`, 'warning');
            return;
        }

        // Add all fetched online subtitles to activeCaptionList without duplicates
        const existingUrls = new Set((activeCaptionList || []).map(c => c.url));
        const newSubs = [];
        for (const s of subs) {
            if (!existingUrls.has(s.proxy_url)) {
                newSubs.push({
                    id: `online_${s.id}`,
                    language: `🌐 ${s.language}`,
                    code: s.code || 'en',
                    url: s.proxy_url,
                    filename: s.filename,
                    isOnline: true
                });
                existingUrls.add(s.proxy_url);
            }
        }

        activeCaptionList = [...newSubs, ...(activeCaptionList || [])];

        // Find best English subtitle or top rated
        const best = newSubs.find(s => s.code === 'en' || (s.language && s.language.toLowerCase().includes('english')))
            || (newSubs.length > 0 ? newSubs[0] : null);

        // Update select dropdown and in-player menu
        const captionSelect = document.getElementById('playerCaptionSelect');
        const subSyncGroup = document.getElementById('subSyncGroup');
        if (subSyncGroup) subSyncGroup.style.display = 'flex';
        if (captionSelect) {
            captionSelect.innerHTML = '<option value="">Subtitles Off</option>' +
                activeCaptionList.map(c => `<option value="${c.url}" ${best && c.url === best.url ? 'selected' : ''}>${escapeHtml(c.language || 'Unknown')}</option>`).join('');
        }

        if (best) {
            changePlayerSubtitle(best.url);
            refreshInPlayerSubMenu(best.url);
            showToast(`Subtitles: ${best.language} (${newSubs.length} subtitles loaded)`, 'success');
        } else {
            renderSettingsSubsList(activeCaptionList);
            refreshInPlayerSubMenu('');
            showToast(`Loaded ${newSubs.length} online subtitles`, 'success');
        }
    } catch (err) {
        showToast(`Online subtitle search failed: ${err.message}`, 'error');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = '🌐 Search Online (Auto-Detect)';
        }
    }
}

function applyOnlineSubtitle(proxyUrl, lang, filename) {
    const cleanLang = lang.replace('🌐 ', '').replace('(Online)', '').trim();
    const onlineItem = {
        id: 'online_' + Date.now(),
        language: `🌐 ${cleanLang} (Online)`,
        code: cleanLang.slice(0, 2).toLowerCase(),
        url: proxyUrl,
        isOnline: true
    };
    activeCaptionList.unshift(onlineItem);
    changePlayerSubtitle(proxyUrl);
    showToast(`Loaded subtitle: ${cleanLang}`, 'success');
}

function changePlayerSpeed(speedVal) {
    const s = parseFloat(speedVal) || 1.0;
    if (plyrInstance) {
        plyrInstance.speed = s;
        showToast(`Speed: ${s}x`);
    }
}

function downloadCurrentStream() {
    if (!currentPlayingStream || !currentPlayingStream.url) {
        showToast('No active stream to download', 'error');
        return;
    }
    const rawTitle = (activeMediaMeta && activeMediaMeta.title) ? activeMediaMeta.title : 'Movie';
    const quality = currentPlayingStream.quality || '1080p';
    const cleanTitle = rawTitle.replace(/[^a-zA-Z0-9_\-]/g, '_').replace(/_+/g, '_').trim();
    const filename = `${cleanTitle}_(${quality}).mp4`;
    const ref = currentPlayingStream.headers?.Referer || 'https://123moviesfree.club/';
    const downloadUrl = `/api/proxy/stream?url=${encodeURIComponent(currentPlayingStream.url)}&referer=${encodeURIComponent(ref)}&download=true&filename=${encodeURIComponent(filename)}`;

    // Show pre-download interstitial ad, then trigger browser save for video + subtitles
    const startDownload = async () => {
        showToast(`⬇ Downloading: ${filename}…`, 'info');
        const a = document.createElement('a');
        a.href = downloadUrl;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => a.remove(), 200);

        // Download matching subtitles alongside video (.vtt / .srt)
        try {
            let subUrl = currentSelectedCaption;
            if (!subUrl && activeCaptionList && activeCaptionList.length > 0) {
                const eng = activeCaptionList.find(c => (c.language || '').toLowerCase().includes('eng')) || activeCaptionList[0];
                subUrl = eng ? eng.url : '';
            }
            if (!subUrl && currentPlayingSubjectId) {
                const capRes = await fetch(`/api/stream/${currentPlayingSubjectId}/captions?se=${currentSeason}&ep=${currentEpisode}`).then(r => r.json()).catch(() => null);
                const list = (capRes && capRes.captions) || [];
                const eng = list.find(c => (c.language || '').toLowerCase().includes('eng')) || list[0];
                subUrl = eng ? eng.url : '';
            }
            if (subUrl) {
                const subExt = subUrl.includes('.srt') ? '.srt' : '.vtt';
                const subFilename = `${cleanTitle}_(${quality})${subExt}`;
                setTimeout(() => {
                    const subLink = document.createElement('a');
                    subLink.href = subUrl;
                    subLink.download = subFilename;
                    subLink.target = '_blank';
                    document.body.appendChild(subLink);
                    subLink.click();
                    setTimeout(() => subLink.remove(), 200);
                    showToast(`⬇ Subtitles downloaded: ${subFilename}`, 'success');
                }, 1000);
            }
        } catch (e) {
            console.warn('Subtitle auto-download error:', e);
        }
    };

    if (typeof AdEngine !== 'undefined' && AdEngine.canShowPreroll()) {
        // Reuse preroll overlay — it auto-resolves after 5s and calls startDownload
        AdEngine.runPrerollIfEligible(startDownload);
    } else {
        startDownload();
    }
}


function copyMpvCommand() {
    if (!currentPlayingStream || !currentPlayingStream.url) { showToast('No active stream', 'error'); return; }
    const referer = (currentPlayingStream.headers || {}).Referer || 'https://123moviesfree.club/';
    const cmd = `mpv "${currentPlayingStream.url}" --http-header-fields="Referer: ${referer}"`;
    navigator.clipboard.writeText(cmd).then(() => showToast('MPV command copied!')).catch(() => prompt('MPV:', cmd));
}

function closePlayerModal() {
    const modal = document.getElementById('playerModal');
    // Exit full screen if browser or stage is in fullscreen
    if (document.fullscreenElement || document.webkitFullscreenElement) {
        try { (document.exitFullscreen || document.webkitExitFullscreen).call(document); } catch { }
    }
    const stage = document.getElementById('videoStage');
    if (stage) {
        stage.classList.remove('is-fullscreen');
        stage.classList.remove('is-iframe-mode');
        stage.classList.remove('hide-cursor');
        stage.classList.remove('hud-hidden');
    }
    if (window._clearStreamWatchdog) window._clearStreamWatchdog();
    if (hlsInstance) {
        try { hlsInstance.destroy(); } catch { }
        hlsInstance = null;
    }
    if (plyrInstance) {
        saveContinueWatching();
        try { plyrInstance.pause(); } catch { }
    }
    const iframe = document.getElementById('cinemaIframe');
    if (iframe) {
        iframe.src = 'about:blank';
        iframe.style.display = 'none';
    }
    const plyrEl = document.querySelector('#videoStage .plyr');
    if (plyrEl) plyrEl.style.display = '';
    const video = getCinemaVideoElement();
    if (video) {
        video.style.display = 'block';
        try { video.pause(); } catch { }
        try { video.removeAttribute('src'); video.load(); } catch { }
    }
    const quickBar = document.getElementById('inPlayerQuickBar');
    if (quickBar) quickBar.style.display = 'flex';
    currentSelectedServer = 'direct';

    // Clear next-episode countdown
    if (nextEpTimer) { clearInterval(nextEpTimer); nextEpTimer = null; }
    const nextEpBox = document.getElementById('nextEpCountdownBox');
    if (nextEpBox) nextEpBox.style.display = 'none';

    // Close any open in-player popovers that may block clicks on search
    document.querySelectorAll('.in-player-popover.open').forEach(p => p.classList.remove('open'));

    if (modal) {
        modal.classList.remove('active');
        // Do NOT set style.display = 'none' — CSS opacity/pointer-events controls visibility
        // Resetting inline display here would prevent the modal from being shown again via classList.add('active')
        modal.style.display = '';
        // Ensure no child element retains focus (blocks search input)
        try { modal.blur(); document.activeElement && document.activeElement.blur(); } catch { }
    }
    document.body.style.overflow = '';

    // Restore the search input's pointer-events (belt-and-suspenders)
    const searchInput = document.getElementById('globalSearchInput');
    if (searchInput) {
        searchInput.style.pointerEvents = 'auto';
        searchInput.removeAttribute('disabled');
    }

    // Reset stream state so next open is fresh
    _streamRefreshInProgress = false;
    _directStreamFailed = false;
    currentPlayingStream = null;
    currentPlayingSubjectId = null;
    currentSeason = 0;
    currentEpisode = 0;
    activeMediaMeta = null;

    // Show exit interstitial if eligible
    if (typeof AdEngine !== 'undefined') {
        AdEngine.showExitInterstitial();
    }
}

async function renderPlayerSeriesRibbon() {
    const ribbon = document.getElementById('playerSeriesRibbon');
    if (!ribbon) return;
    const isStrictSeries = Boolean(
        activeMediaMeta && (activeMediaMeta.type === 'Series' || activeMediaMeta.type === 'TV Series' || activeMediaMeta.subject_type === 2)
    );
    if (!isStrictSeries) {
        ribbon.style.display = 'none';
        return;
    }
    ribbon.style.display = 'block';

    const seasonsWrap = document.getElementById('playerRibbonSeasons');
    const epWrap = document.getElementById('playerRibbonEpisodes');

    let seasonList = (activeMediaMeta && activeMediaMeta.seasons) ? activeMediaMeta.seasons : [];

    // Dynamically load seasons if not present in memory
    if ((!seasonList || seasonList.length === 0) && currentPlayingSubjectId) {
        try {
            const epData = await fetch(`/episodes/${currentPlayingSubjectId}`).then(r => r.json());
            if (epData && epData.seasons && epData.seasons.length > 0) {
                seasonList = epData.seasons;
                if (!activeMediaMeta) activeMediaMeta = {};
                activeMediaMeta.seasons = seasonList;
            }
        } catch { }
    }

    const curSeNum = Number(currentSeason || 1);

    if (seasonsWrap) {
        if (seasonList.length > 1) {
            seasonsWrap.innerHTML = seasonList.map(s => {
                const sNum = Number(s.season ?? s.season_number ?? 1);
                const isCur = sNum === curSeNum;
                return `
                    <button class="ribbon-season-btn ${isCur ? 'active' : ''}" onclick="switchPlayerRibbonSeason(${sNum})">
                        Season ${sNum}
                    </button>
                `;
            }).join('');
        } else {
            seasonsWrap.innerHTML = `<span class="ribbon-season-label">Season ${curSeNum}</span>`;
        }
    }

    if (epWrap) {
        const curSeasonObj = seasonList.find(s => Number(s.season ?? s.season_number ?? 1) === curSeNum);
        // ── FIX: Use actual episode list from API to avoid phantom episode buttons ──
        // Prefer explicit episodes array, then episode_count from season, then episode_count from meta
        // Never fall back to a hardcoded 24 — only render what actually exists
        let episodeNumbers = [];
        if (curSeasonObj && curSeasonObj.episodes && curSeasonObj.episodes.length > 0) {
            episodeNumbers = curSeasonObj.episodes.map(e => e.episode);
        } else if (curSeasonObj && curSeasonObj.episode_count) {
            const maxEp = curSeasonObj.episode_count;
            for (let i = 1; i <= maxEp; i++) episodeNumbers.push(i);
        } else if (activeMediaMeta && activeMediaMeta.episode_count) {
            const maxEp = activeMediaMeta.episode_count;
            for (let i = 1; i <= maxEp; i++) episodeNumbers.push(i);
        } else if (seasonList.length > 0) {
            // As last resort, show 1 episode placeholder until the user clicks into it
            episodeNumbers = [1];
        }
        const curEpNum = Number(currentEpisode || 1);
        let epHtml = '';
        for (const ep of episodeNumbers) {
            const isPlaying = ep === curEpNum;
            epHtml += `<button class="ribbon-ep-btn ${isPlaying ? 'active' : ''}" onclick="playDetailEpisode('${currentPlayingSubjectId}', ${curSeNum}, ${ep})">
                Ep ${ep} ${isPlaying ? '▶' : ''}
            </button>`;
        }
        epWrap.innerHTML = epHtml || '<span style="color:var(--text-muted);font-size:0.85rem;padding:6px">Episodes loading…</span>';
    }
}

function switchPlayerRibbonSeason(seasonNum) {
    currentSeason = Number(seasonNum);
    currentEpisode = 1;
    renderPlayerSeriesRibbon();
    playDetailEpisode(currentPlayingSubjectId, currentSeason, 1);
}

function copyCurrentStreamUrl() {
    if (currentPlayingStream && currentPlayingStream.url) copyStreamUrl(currentPlayingStream.url);
}

function copyStreamUrl(url) {
    navigator.clipboard.writeText(url).then(() => showToast('Stream URL copied!')).catch(() => prompt('URL:', url));
}

// ─── MINI PLAYER ─────────────────────────────────────────────────────────────
function toggleMiniPlayer() {
    // Exit browser fullscreen if active
    if (document.fullscreenElement || document.webkitFullscreenElement) {
        try { (document.exitFullscreen || document.webkitExitFullscreen).call(document); } catch { }
    }
    const stage = document.getElementById('videoStage');
    if (stage) stage.classList.remove('is-fullscreen');

    const modal = document.getElementById('playerModal');
    const dock = document.getElementById('miniPlayerDock');
    if (modal) {
        modal.classList.remove('active');
        modal.style.display = '';
    }
    document.body.style.overflow = '';
    if (dock) dock.style.display = 'block';
    safeText('miniTitle', (activeMediaMeta && activeMediaMeta.title) ? activeMediaMeta.title : 'Playing');
}

function expandMiniPlayer() {
    const dock = document.getElementById('miniPlayerDock');
    if (dock) dock.style.display = 'none';
    const modal = document.getElementById('playerModal');
    if (modal) {
        modal.style.display = '';
        modal.classList.add('active');
    }
    document.body.style.overflow = 'hidden';
}

function closeMiniPlayer() {
    const dock = document.getElementById('miniPlayerDock');
    dock.style.display = 'none';
}

// ─── CONTINUE WATCHING ────────────────────────────────────────────────────────
function getContinueWatching() {
    try { return JSON.parse(localStorage.getItem('moviebox_continue') || '[]'); } catch { return []; }
}

function getLastWatchedProgress(subjectId) {
    if (!subjectId) return null;
    const list = getContinueWatching();
    return list.find(i => String(i.subject_id) === String(subjectId)) || null;
}

function saveContinueWatching() {
    if (!currentPlayingSubjectId) return;
    const v = getCinemaVideoElement();
    const curTime = (plyrInstance && !isNaN(plyrInstance.currentTime)) ? plyrInstance.currentTime : (v ? v.currentTime : 0);
    const totalDuration = (plyrInstance && !isNaN(plyrInstance.duration)) ? plyrInstance.duration : (v ? v.duration : 0);
    if (curTime < 5) return;
    const list = getContinueWatching().filter(i => String(i.subject_id) !== String(currentPlayingSubjectId));
    const isExplicitSeries = Boolean(Number(currentSeason || 0) > 0 || Number(currentEpisode || 0) > 0);
    const isMovie = !isExplicitSeries && Boolean(activeMediaMeta && (activeMediaMeta.subject_type === 1 || activeMediaMeta.type === 'Movie'));
    list.unshift({
        subject_id: String(currentPlayingSubjectId),
        title: (activeMediaMeta && activeMediaMeta.title) ? activeMediaMeta.title : 'Stream',
        cover: activeMediaMeta ? activeMediaMeta.cover : null,
        currentTime: Math.floor(curTime),
        duration: Math.floor(totalDuration || 0),
        progress: totalDuration > 0 ? (curTime / totalDuration) * 100 : 0,
        season: isMovie ? 0 : Number(currentSeason || 0),
        episode: isMovie ? 0 : Number(currentEpisode || 0),
        savedAt: Date.now()
    });
    localStorage.setItem('moviebox_continue', JSON.stringify(list.slice(0, 30)));
    renderContinueWatching();
}

function formatDuration(seconds) {
    if (!seconds || seconds < 60) return `${Math.floor(seconds || 0)}s`;
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = Math.floor(seconds % 60);
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m ${s > 0 ? s + 's' : ''}`;
}

function renderContinueWatching() {
    const shelf = document.getElementById('continueWatchingShelf');
    const grid = document.getElementById('continueWatchingGrid');
    if (!shelf || !grid) return;
    const list = getContinueWatching();
    if (!list.length) { shelf.style.display = 'none'; return; }

    shelf.style.display = 'block';
    grid.innerHTML = list.map(item => {
        const fallback = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIzMDAiIGhlaWdodD0iMTUwIj48cmVjdCBmaWxsPSIjMGQxMDIwIiB3aWR0aD0iMTAwJSIgaGVpZ2h0PSIxMDAlIi8+PHRleHQgeD0iNTAlIiB5PSI1MCUiIGZpbGw9IiM4YjVjZjYiIGZvbnQtZmFtaWx5PSJzYW5zLXNlcmlmIiBmb250LXNpemU9IjE0IiB0ZXh0LWFuY2hvcj0ibWlkZGxlIj5Nb3ZpZUJveDwvdGV4dD48L3N2Zz4=';
        const cover = item.cover || fallback;
        const pct = Math.min(100, Math.round(item.progress || 0));
        const timeLeft = item.duration ? formatDuration(item.duration - item.currentTime) : null;
        const epLabel = item.season > 0 ? ` · S${item.season}E${item.episode}` : '';
        const clickAction = (item.season > 0 && item.episode > 0)
            ? `playDetailEpisode('${item.subject_id}', ${item.season}, ${item.episode}, ${item.currentTime})`
            : `quickPlay('${item.subject_id}', '${escapeAttr(item.title)}', ${item.currentTime})`;
        return `
            <div class="continue-card" onclick="${clickAction}">
                <div class="continue-thumb-wrap">
                    <img class="continue-thumb" src="${cover}" alt="${escapeHtml(item.title)}" onerror="this.onerror=null; this.src='${fallback}'">
                    <div class="continue-progress-overlay">
                        <span class="continue-pct-label">${pct}%</span>
                        ${timeLeft ? `<span class="continue-left-label">${timeLeft} left</span>` : ''}
                    </div>
                    <div class="continue-bar-bg"><div class="continue-bar-fill" style="width:${pct}%"></div></div>
                </div>
                <div class="continue-body">
                    <div class="continue-title">${escapeHtml(item.title)}${epLabel}</div>
                    <div class="continue-time">Resume: ${formatDuration(item.currentTime)} watched</div>
                </div>
            </div>`;
    }).join('');
}

function clearContinueWatching() {
    localStorage.removeItem('moviebox_continue');
    renderContinueWatching();
    showToast('Watch history cleared');
}

// ─── WATCHLIST ────────────────────────────────────────────────────────────────
function getWatchlist() {
    try { return JSON.parse(localStorage.getItem('moviebox_watchlist') || '[]'); } catch { return []; }
}

function updateWatchlistBadge() {
    const badge = document.getElementById('watchlistCountBadge');
    if (badge) badge.textContent = getWatchlist().length;
}

function isItemInWatchlist(sid) { return getWatchlist().some(i => i.subject_id === sid); }

function toggleDetailWatchlist() {
    if (!activeDetailItem) return;
    const inList = isItemInWatchlist(activeDetailItem.subject_id);
    let list = getWatchlist();
    if (inList) {
        list = list.filter(i => i.subject_id !== activeDetailItem.subject_id);
        document.getElementById('detailWatchlistText').textContent = 'Add to Watchlist';
        showToast(`Removed "${activeDetailItem.title}" from Watchlist`);
    } else {
        list.push(activeDetailItem);
        document.getElementById('detailWatchlistText').textContent = '✓ In Watchlist';
        showToast(`Saved "${activeDetailItem.title}" to Watchlist!`);
    }
    localStorage.setItem('moviebox_watchlist', JSON.stringify(list));
    updateWatchlistBadge();
    if (currentTab === 'watchlist') renderWatchlistGrid();
}

// ─── LIVE SPORTS TAB & PLAYER INTEGRATION ────────────────────────────────────
let _liveSportsChannels = [];
let _liveSportsCategory = 'all';
let _liveSportsStatus = 'live';

async function loadLiveSports(forceRefresh = false) {
    const grid = document.getElementById('sportsCatalogGrid');
    const pills = document.getElementById('sportsCategoryPills');
    const sub = document.getElementById('sportsSubtitle');
    if (!grid) return;

    if (!forceRefresh && _liveSportsChannels.length > 0 && grid.dataset.loaded === '1') {
        renderLiveSportsGrid();
        return;
    }

    grid.innerHTML = '<div class="grid-loading">Scanning live sports matches…</div>';
    try {
        const res = await fetch('/api/sports/channels').then(r => r.json());
        if (!res.available) {
            if (sub) sub.textContent = 'Live Sports server is offline';
            grid.innerHTML = `<div class="grid-loading" style="grid-column:1/-1;max-width:600px;margin:24px auto;text-align:center;">
                <p style="margin-bottom:8px;color:#f87171;font-weight:700;">Live Sports backend not reachable</p>
                <p style="font-size:13px;color:#94a3b8;">Check nuvio-live-sports on port 7000 and click Refresh.</p>
            </div>`;
            if (pills) pills.innerHTML = '';
            return;
        }
        _liveSportsChannels = res.channels || [];
        grid.dataset.loaded = '1';
        if (sub) sub.textContent = `${_liveSportsChannels.length} live matches, upcoming fixtures & 24/7 channels`;
        renderLiveSportsPills();
        renderLiveSportsStatusTabs();
        renderLiveSportsGrid();
    } catch (err) {
        grid.innerHTML = `<div class="grid-loading">Failed to load Live Sports: ${escapeHtml(err.message)}</div>`;
    }
}

function _sportCircleSvg(sportKey) {
    const k = String(sportKey || '').toLowerCase();
    if (k === 'all') return '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>';
    if (k.includes('cricket')) return '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 5L9 15l-4 4"/><path d="M15 3l6 6-4 4-6-6 4-4z"/><circle cx="7" cy="10" r="2.2"/></svg>';
    if (k.includes('football') || k.includes('soccer')) return '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><polygon points="12 7 16 10 14.5 15 9.5 15 8 10"/></svg>';
    if (k.includes('basket')) return '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8M12 3v18"/></svg>';
    if (k.includes('motor')) return '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 15V5h12l-2 4 2 4H4"/><circle cx="12" cy="17" r="2"/><path d="M5 17h5M14 17h5"/></svg>';
    if (k.includes('mma') || k.includes('fight')) return '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 11V6a2 2 0 0 0-2-2 2 2 0 0 0-2 2v0M14 10V4a2 2 0 0 0-2-2 2 2 0 0 0-2 2v2M10 10.5V6a2 2 0 0 0-2-2 2 2 0 0 0-2 2v8a6 6 0 0 0 12 0v-3z"/></svg>';
    if (k.includes('hockey')) return '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 18h10a3 3 0 0 0 3-3V4"/><circle cx="6" cy="18" r="1.5"/></svg>';
    if (k.includes('tennis')) return '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M6.5 5.5a8 8 0 0 1 0 13M17.5 5.5a8 8 0 0 0 0 13"/></svg>';
    return '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="6" width="18" height="12" rx="2"/><polygon points="10 9 15 12 10 15"/></svg>';
}

function renderLiveSportsPills() {
    const pills = document.getElementById('sportsCategoryPills');
    if (!pills) return;
    const counts = { all: 0 };
    const sportLabels = {};
    for (const c of _liveSportsChannels) {
        if (_liveSportsStatus === 'live' && c.status !== 'live') continue;
        if (_liveSportsStatus === 'upcoming' && c.status !== 'upcoming') continue;
        if (_liveSportsStatus === 'channel' && c.status !== 'channel') continue;
        counts.all++;
        const sp = c.sport || c.group || 'Other';
        const key = sp.toLowerCase();
        counts[key] = (counts[key] || 0) + 1;
        if (!sportLabels[key]) sportLabels[key] = sp;
    }
    const keys = ['all', ...Object.keys(sportLabels).sort((a, b) => (counts[b] || 0) - (counts[a] || 0))];
    pills.innerHTML = keys.map(k => {
        const label = k === 'all' ? 'All' : sportLabels[k];
        const cnt = counts[k] || 0;
        const active = _liveSportsCategory === k ? 'active' : '';
        return `
        <button class="sport-circle-item ${active}" onclick="filterSportsCategory('${escapeHtml(k)}')">
            <div class="sport-circle-ring">
                ${_sportCircleSvg(k)}
                ${cnt > 0 ? `<span class="sport-circle-badge">${cnt}</span>` : ''}
            </div>
            <span class="sport-circle-label">${escapeHtml(label)}</span>
        </button>`;
    }).join('');
}

function renderLiveSportsStatusTabs() {
    const wrap = document.getElementById('sportsStatusTabs');
    if (!wrap) return;
    const liveCnt = _liveSportsChannels.filter(c => c.status === 'live').length;
    const upCnt = _liveSportsChannels.filter(c => c.status === 'upcoming').length;
    const chCnt = _liveSportsChannels.filter(c => c.status === 'channel').length;
    const tabs = [
        { id: 'live', label: `Live (${liveCnt})` },
        { id: 'upcoming', label: `Upcoming (${upCnt})` },
        { id: 'channel', label: `24/7 TV (${chCnt})` },
        { id: 'all', label: `All (${_liveSportsChannels.length})` },
    ];
    wrap.innerHTML = tabs.map(t => `
        <button class="sport-status-tab ${_liveSportsStatus === t.id ? 'active' : ''}" onclick="filterSportsStatus('${t.id}')">${escapeHtml(t.label)}</button>
    `).join('');
}

function filterSportsStatus(st) {
    _liveSportsStatus = st || 'live';
    _liveSportsCategory = 'all';
    renderLiveSportsStatusTabs();
    renderLiveSportsPills();
    renderLiveSportsGrid();
}

function filterSportsCategory(cat) {
    _liveSportsCategory = (cat || 'all').toLowerCase();
    renderLiveSportsPills();
    renderLiveSportsGrid();
}

function _sportVisualMeta(name, group) {
    const t = `${name} ${group}`.toLowerCase();
    if (/cricket|willow|ipl|psl|cpl/.test(t)) return { icon: '🏏', bg: 'linear-gradient(135deg,#064e3b,#0f172a)' };
    if (/soccer|football|premier|liga|serie|bundesliga|isl|ucl|fifa|bein/.test(t)) return { icon: '⚽', bg: 'linear-gradient(135deg,#1e3a8a,#0f172a)' };
    if (/nba|basket/.test(t)) return { icon: '🏀', bg: 'linear-gradient(135deg,#7c2d12,#0f172a)' };
    if (/ufc|wwe|fight|boxing|combate|mma/.test(t)) return { icon: '🥊', bg: 'linear-gradient(135deg,#7f1d1d,#0f172a)' };
    if (/f1|motor|nascar|motogp|racing/.test(t)) return { icon: '🏎️', bg: 'linear-gradient(135deg,#701a75,#0f172a)' };
    if (/tennis|wta|atp/.test(t)) return { icon: '🎾', bg: 'linear-gradient(135deg,#3f6212,#0f172a)' };
    if (/nhl|hockey/.test(t)) return { icon: '🏒', bg: 'linear-gradient(135deg,#164e63,#0f172a)' };
    return { icon: '📺', bg: 'linear-gradient(135deg,#1e293b,#090d16)' };
}

const _sportsPreviewCache = new Map();
let _sportsPreviewObserver = null;
let _sportsPreviewQueue = [];
let _sportsPreviewActive = 0;
const _sportsPreviewInFlight = new Set();
const _sportsPreviewAborters = new Set();

function _stopSportsPreviews() {
    _sportsPreviewQueue = [];
    if (_sportsPreviewObserver) {
        _sportsPreviewObserver.disconnect();
        _sportsPreviewObserver = null;
    }
    _sportsPreviewAborters.forEach(fn => { try { fn(); } catch (_) {} });
    _sportsPreviewAborters.clear();
    _sportsPreviewInFlight.clear();
    _sportsPreviewActive = 0;
}

function _applySportsPreviewToCard(channelId, dataUrl) {
    document.querySelectorAll(`.sport-card[data-sport-id="${CSS.escape(String(channelId))}"] .sport-card-banner`).forEach(banner => {
        let img = banner.querySelector('img.sport-banner-img');
        if (!img) {
            img = document.createElement('img');
            img.className = 'sport-banner-img';
            img.style.cssText = 'width:100%;height:100%;object-fit:cover;';
            banner.prepend(img);
        }
        img.src = dataUrl;
        img.alt = 'Live preview';
    });
}

function _pumpSportsPreviewQueue() {
    while (_sportsPreviewActive < 2 && _sportsPreviewQueue.length > 0) {
        const job = _sportsPreviewQueue.shift();
        if (!job || _sportsPreviewInFlight.has(job.id)) continue;
        const cached = _sportsPreviewCache.get(job.id);
        if (cached && (Date.now() - cached.ts) < 180000) {
            _applySportsPreviewToCard(job.id, cached.url);
            continue;
        }
        _sportsPreviewActive++;
        _sportsPreviewInFlight.add(job.id);
        _captureSportsFrame(job.id, job.streamUrl).finally(() => {
            _sportsPreviewActive = Math.max(0, _sportsPreviewActive - 1);
            _sportsPreviewInFlight.delete(job.id);
            _pumpSportsPreviewQueue();
        });
    }
}

function _captureSportsFrame(channelId, streamUrl) {
    return new Promise((resolve) => {
        let done = false;
        let hls = null;
        let timer = null;
        const video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.autoplay = true;
        video.crossOrigin = 'anonymous';

        const cleanup = () => {
            if (done) return;
            done = true;
            if (timer) clearTimeout(timer);
            _sportsPreviewAborters.delete(cleanup);
            try { if (hls) hls.destroy(); } catch (_) {}
            try {
                video.pause();
                video.removeAttribute('src');
                video.load();
            } catch (_) {}
            resolve();
        };
        _sportsPreviewAborters.add(cleanup);

        const grabFrame = () => {
            if (done || !video.videoWidth || !video.videoHeight) return;
            try {
                const canvas = document.createElement('canvas');
                canvas.width = 320;
                canvas.height = 180;
                const ctx = canvas.getContext('2d');
                ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
                if (dataUrl && dataUrl.length > 1200) {
                    _sportsPreviewCache.set(channelId, { url: dataUrl, ts: Date.now() });
                    _applySportsPreviewToCard(channelId, dataUrl);
                }
            } catch (_) {}
            cleanup();
        };

        timer = setTimeout(cleanup, 7000);
        video.addEventListener('loadeddata', grabFrame, { once: true });
        video.addEventListener('canplay', grabFrame, { once: true });
        video.addEventListener('timeupdate', () => {
            if (video.videoWidth > 0 && video.readyState >= 2) grabFrame();
        });
        video.addEventListener('error', cleanup, { once: true });

        if (typeof Hls !== 'undefined' && Hls.isSupported()) {
            hls = new Hls({
                enableWorker: true,
                lowLatencyMode: true,
                maxBufferLength: 4,
                maxMaxBufferLength: 6,
                manifestLoadingTimeOut: 6000,
                levelLoadingTimeOut: 6000,
                fragLoadingTimeOut: 6500,
            });
            hls.on(Hls.Events.MANIFEST_PARSED, () => {
                video.play().catch(() => {});
            });
            hls.on(Hls.Events.ERROR, (_, data) => {
                if (data && data.fatal) cleanup();
            });
            hls.loadSource(streamUrl);
            hls.attachMedia(video);
        } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
            video.src = streamUrl;
            video.play().catch(() => {});
        } else {
            cleanup();
        }
    });
}

function _scheduleSportsPreviews() {
    _stopSportsPreviews();
    const cards = document.querySelectorAll('#sportsCatalogGrid .sport-card[data-sport-id]');
    if (!cards.length) return;
    const queueCard = (card) => {
        const id = card.getAttribute('data-sport-id');
        const streamUrl = card.getAttribute('data-sport-stream');
        if (!id || !streamUrl) return;
        const cached = _sportsPreviewCache.get(id);
        if (cached && (Date.now() - cached.ts) < 180000) {
            _applySportsPreviewToCard(id, cached.url);
            return;
        }
        if (!_sportsPreviewQueue.some(j => j.id === id) && !_sportsPreviewInFlight.has(id)) {
            _sportsPreviewQueue.push({ id, streamUrl });
            _pumpSportsPreviewQueue();
        }
    };
    if ('IntersectionObserver' in window) {
        _sportsPreviewObserver = new IntersectionObserver((entries) => {
            entries.forEach(entry => {
                if (entry.isIntersecting) {
                    _sportsPreviewObserver?.unobserve(entry.target);
                    queueCard(entry.target);
                }
            });
        }, { rootMargin: '180px 0px' });
        cards.forEach(c => _sportsPreviewObserver.observe(c));
    } else {
        Array.from(cards).slice(0, 12).forEach(queueCard);
    }
}

function _teamMonogram(name) {
    const words = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!words.length) return 'TV';
    if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
    return (words[0][0] + words[1][0]).toUpperCase();
}

function renderLiveSportsGrid() {
    const grid = document.getElementById('sportsCatalogGrid');
    if (!grid) return;
    const q = (document.getElementById('sportsSearchInput')?.value || '').trim().toLowerCase();
    let list = _liveSportsChannels;
    if (_liveSportsStatus !== 'all') {
        list = list.filter(c => c.status === _liveSportsStatus);
    }
    if (_liveSportsCategory !== 'all') {
        list = list.filter(c => String(c.sport || c.group || '').toLowerCase() === _liveSportsCategory);
    }
    if (q) {
        list = list.filter(c => `${c.name} ${c.league || ''} ${c.group || ''}`.toLowerCase().includes(q));
    }
    if (!list.length) {
        _stopSportsPreviews();
        grid.innerHTML = '<div class="grid-loading" style="grid-column:1/-1;">No matches found in this category right now.</div>';
        return;
    }
    grid.innerHTML = list.map(ch => {
        const isLive = ch.status === 'live';
        const timeLabel = ch.match_time || (isLive ? 'LIVE' : (ch.group || '24/7'));
        const t1 = ch.team1 || ch.name;
        const t2 = ch.team2 || '';
        const l1 = ch.logo1 || '';
        const l2 = ch.logo2 || '';
        const lgLogo = ch.league_logo || '';
        const crestHtml = (logo, team) => logo
            ? `<div class="sport-crest"><img src="${escapeHtml(logo)}" alt="" loading="lazy" onerror="this.parentNode.textContent='${escapeHtml(_teamMonogram(team))}'"></div>`
            : `<div class="sport-crest">${escapeHtml(_teamMonogram(team))}</div>`;

        return `
        <div class="sport-fixture-card" onclick="playLiveSportChannel('${escapeHtml(ch.id)}', '${escapeHtml(ch.name.replace(/'/g, "\\'"))}', '${escapeHtml(ch.stream_url)}')">
            <div class="sport-fixture-top">
                <div class="sport-fixture-league">
                    ${lgLogo ? `<img src="${escapeHtml(lgLogo)}" alt="" onerror="this.style.display='none'">` : ''}
                    <span>${escapeHtml(ch.league || ch.sport || ch.group || 'Sports')}</span>
                </div>
                <div class="sport-fixture-time ${isLive ? 'is-live' : ''}">
                    ${isLive ? '<span class="sport-live-dot"></span>' : ''}
                    <span>${escapeHtml(timeLabel)}</span>
                </div>
            </div>
            ${t2 ? `
            <div class="sport-fixture-teams">
                <div class="sport-team-side">
                    ${crestHtml(l1, t1)}
                    <div class="sport-team-name">${escapeHtml(t1)}</div>
                </div>
                <div class="sport-vs-pill">VS</div>
                <div class="sport-team-side right">
                    ${crestHtml(l2, t2)}
                    <div class="sport-team-name">${escapeHtml(t2)}</div>
                </div>
            </div>` : `
            <div class="sport-team-side">
                ${crestHtml(l1 || ch.poster, t1)}
                <div class="sport-team-name">${escapeHtml(t1)}</div>
            </div>`}
        </div>
        `;
    }).join('');
}

async function playLiveSportChannel(channelId, channelName, streamUrl) {
    _stopSportsPreviews();
    window._failedStreamUrls = new Set();
    window._triedTier2Fallback = true;
    currentPlayingSubjectId = `sport_${channelId}`;
    currentSeason = 0;
    currentEpisode = 0;
    const chObj = (_liveSportsChannels || []).find(c => String(c.id) === String(channelId));
    activeMediaMeta = { title: channelName, type: 'Live Sports', subject_type: 1, cover: (chObj && (chObj.poster || chObj.logo)) || null };
    const modal = document.getElementById('playerModal');
    if (modal) modal.classList.add('active');
    const titleEl = document.getElementById('playerHeaderTitle');
    if (titleEl) titleEl.textContent = channelName;
    const errEl = document.getElementById('playerErrorState');
    if (errEl) errEl.style.display = 'none';
    showBuffering('Finding fastest HD streams…');

    let resolved = [];
    if (String(streamUrl || '').includes('/api/sports/resolve/')) {
        try {
            const res = await fetch(streamUrl).then(r => r.json());
            resolved = Array.isArray(res.streams) ? res.streams : [];
        } catch (e) {
            console.warn('[LiveSports] resolve failed:', e);
        }
    }

    if (!resolved.length || resolved.every(s => s.healthy === false)) {
        hideBuffering();
        showToast('This match stream is currently offline/blocked on web. Try another match!', 'warning');
        if (errEl) errEl.style.display = 'flex';
        return;
    }

    activeStreamList = resolved;
    activeDubsList = [];
    activeCaptionList = [];
    _liveFailedServerIds = new Set();
    _testedServersList = activeStreamList.map((st, idx) => ({
        id: idx === 0 ? 'direct' : `direct_${idx + 1}`,
        name: st.source,
        status: 'healthy',
        latency_ms: 0,
        type: 'direct',
        stream_meta: st,
    }));
    currentSelectedServer = 'direct';
    const loadingState = document.getElementById('playerLoadingState');
    const errorState = document.getElementById('playerErrorState');
    if (loadingState) loadingState.style.display = 'none';
    if (errorState) errorState.style.display = 'none';
    renderSettingsServerList(_testedServersList, 'direct');
    renderInPlayerServerDropdown();
    renderPlayerServerPills();
    renderSettingsAudioList([]);
    renderSettingsSubsList([]);
    playInCinemaModal(encodeURIComponent(JSON.stringify(activeStreamList[0])), 0);
}

function renderWatchlistGrid() {
    const grid = document.getElementById('watchlistGrid');
    if (!grid) return;
    const list = getWatchlist();
    if (!list.length) {
        grid.innerHTML = '<div class="grid-loading">Your watchlist is empty. Click any title\'s detail to add.</div>';
        return;
    }
    grid.innerHTML = list.map(item => createMediaCardHtml(item)).join('');
}

function clearWatchlist() {
    if (!confirm('Clear your entire watchlist?')) return;
    localStorage.removeItem('moviebox_watchlist');
    updateWatchlistBadge();
    renderWatchlistGrid();
    showToast('Watchlist cleared');
}

// ─── DETAIL MODAL ─────────────────────────────────────────────────────────────
async function openDetailsModal(subjectId) {
    if (!subjectId || subjectId === 'None' || subjectId === 'undefined') {
        showToast('Invalid title ID', 'error');
        return;
    }
    const modal = document.getElementById('detailModal');
    if (modal) {
        modal.style.display = 'flex';
        modal.classList.add('active');
    }
    document.body.style.overflow = 'hidden';

    document.getElementById('detailTitleText').textContent = 'Loading…';
    document.getElementById('detailPlotText').textContent = '';
    document.getElementById('detailGenresText').textContent = '';
    document.getElementById('detailPoster').src = '';
    document.getElementById('detailTypeBadge').style.display = 'none';
    document.getElementById('detailRatingBadge').style.display = 'none';
    document.getElementById('detailYearBadge').style.display = 'none';
    document.getElementById('detailDurationBadge').style.display = 'none';
    const infoGrid = document.getElementById('detailInfoGrid');
    if (infoGrid) infoGrid.style.display = 'none';
    document.getElementById('detailSeriesContainer').style.display = 'none';
    document.getElementById('detailDubsSection').style.display = 'none';

    try {
        // Use cache-first fetch for detail + parallel episodes fetch
        const [detailResult, episodesResult] = await Promise.allSettled([
            _fetchDetail(subjectId),
            fetch(`/episodes/${subjectId}`).then(r => r.json()).catch(() => null)
        ]);

        const d = detailResult.status === 'fulfilled' ? detailResult.value : null;
        const ep = episodesResult.status === 'fulfilled' ? episodesResult.value : null;

        if (!d || !d.title) throw new Error('Failed to load details');

        document.getElementById('detailTitleText').textContent = d.title || 'Untitled';
        document.getElementById('detailPlotText').textContent = d.description || 'No synopsis available.';

        if (d.type) {
            const tb = document.getElementById('detailTypeBadge');
            tb.textContent = d.type;
            tb.style.display = 'inline-flex';
        }
        if (d.imdb_rating) {
            const rb = document.getElementById('detailRatingBadge');
            rb.textContent = `★ ${d.imdb_rating} IMDb`;
            rb.style.display = 'inline-flex';
        }
        if (d.release_date) {
            const yb = document.getElementById('detailYearBadge');
            yb.textContent = d.release_date.slice(0, 4);
            yb.style.display = 'inline-flex';
        }
        if (d.duration) {
            const db = document.getElementById('detailDurationBadge');
            db.textContent = d.duration;
            db.style.display = 'inline-flex';
        }

        document.getElementById('detailGenresText').textContent = d.genre || '';
        document.getElementById('detailLanguagesText').textContent = d.language || 'English';
        document.getElementById('detailCountryText').textContent = d.country || 'International';
        document.getElementById('detailSubjectIdText').textContent = subjectId;

        // Director & Cast
        const directorEl = document.getElementById('detailDirectorText');
        const castEl = document.getElementById('detailCastText');
        const dirBlock = document.getElementById('detailDirectorBlock');
        const castBlock = document.getElementById('detailCastBlock');
        if (directorEl && d.director) {
            directorEl.textContent = d.director;
            if (dirBlock) dirBlock.style.display = 'block';
        } else if (dirBlock) dirBlock.style.display = 'none';
        if (castEl && d.cast) {
            castEl.textContent = Array.isArray(d.cast) ? d.cast.slice(0, 5).join(', ') : d.cast;
            if (castBlock) castBlock.style.display = 'block';
        } else if (castBlock) castBlock.style.display = 'none';

        // IMDb vote count / viewers
        const voteEl = document.getElementById('detailVoteText');
        const voteBlock = document.getElementById('detailVoteBlock');
        if (voteEl && d.viewers) {
            const viewNum = parseInt(d.viewers);
            voteEl.textContent = viewNum > 1000000 ? `${(viewNum / 1000000).toFixed(1)}M viewers` : viewNum > 1000 ? `${(viewNum / 1000).toFixed(0)}K viewers` : `${viewNum} viewers`;
            if (voteBlock) voteBlock.style.display = 'block';
        } else if (voteBlock) voteBlock.style.display = 'none';

        // Content rating
        const crEl = document.getElementById('detailContentRatingBadge');
        if (crEl) {
            if (d.content_rating) {
                crEl.textContent = d.content_rating;
                crEl.style.display = 'inline-flex';
            } else {
                crEl.style.display = 'none';
            }
        }

        if (infoGrid) infoGrid.style.display = 'grid';

        if (d.cover) document.getElementById('detailPoster').src = d.cover;

        // Backdrop glow behind modal
        const detailCard = document.querySelector('.detail-modal-card');
        if (detailCard && (d.backdrop || d.cover)) {
            detailCard.style.setProperty('--detail-backdrop', `url('${d.backdrop || d.cover}')`);
        }

        // Dubs
        const dubs = d.dubs || [];
        if (dubs.length > 0) {
            document.getElementById('detailDubsSection').style.display = 'block';
            document.getElementById('detailDubsPills').innerHTML = dubs.map(dub => `
                <button class="dub-pill ${dub.subject_id === subjectId ? 'active' : ''}"
                    onclick="openDetailsModal('${dub.subject_id}')">
                    ${escapeHtml(dub.lang_name)}
                </button>`).join('');
        }

        activeDetailItem = {
            subject_id: subjectId,
            title: d.title || 'Untitled',
            cover: d.cover,
            rating: d.imdb_rating || 'N/A',
            year: d.release_date ? d.release_date.slice(0, 4) : '',
            type: d.type || 'Movie'
        };

        const watchlistTxt = document.getElementById('detailWatchlistText');
        if (watchlistTxt) watchlistTxt.textContent = isItemInWatchlist(subjectId) ? '✓ In Watchlist' : 'Add to Watchlist';

        const titleEl = document.getElementById('detailTitleText');
        if (d.coming_soon) {
            titleEl.innerHTML = `${escapeHtml(d.title || 'Untitled')} <span class="title-coming-soon-badge">Coming Soon</span>`;
        } else {
            titleEl.textContent = d.title || 'Untitled';
        }

        const csBadge = document.getElementById('detailComingSoonBadge');
        if (csBadge) {
            if (d.coming_soon) {
                csBadge.textContent = d.coming_soon_date ? `⏳ COMING SOON (${d.coming_soon_date})` : '⏳ COMING SOON';
                csBadge.style.display = 'inline-flex';
            } else {
                csBadge.style.display = 'none';
            }
        }

        const streamBtn = document.getElementById('detailStreamBtn');
        // Watch Trailer button — declared here so coming_soon block can reference it
        const trailerBtn = document.getElementById('detailTrailerBtn');
        const seasons = ep ? ep.seasons : null;

        const saved = getLastWatchedProgress(subjectId);
        const hasSeries = Boolean((seasons && seasons.length > 0) || d.type === 'Series' || d.type === 'TV Series');
        const isMovie = !hasSeries && Boolean(d.subject_type === 1 || d.type === 'Movie');

        let resumeSeason = 1;
        let resumeEpisode = 1;
        let resumeTime = 0;

        if (saved) {
            if (hasSeries && saved.season > 0) resumeSeason = Number(saved.season);
            if (hasSeries && saved.episode > 0) resumeEpisode = Number(saved.episode);
            if (saved.currentTime > 15 && (!saved.duration || saved.currentTime < saved.duration * 0.95)) {
                resumeTime = saved.currentTime;
            }
        }

        if (d.coming_soon) {
            if (streamBtn) {
                streamBtn.innerHTML = `
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
                    <span>Coming Soon</span>
                `;
                streamBtn.className = 'btn btn-secondary btn-block btn-coming-soon';
                streamBtn.style.background = '';
                streamBtn.onclick = () => {
                    showToast(`"${d.title}" is an upcoming title and has not been released yet.`, 'info');
                };
            }
            if (trailerBtn) trailerBtn.style.display = 'none';
        } else {
            if (streamBtn) {
                if (resumeTime > 0) {
                    const label = hasSeries
                        ? `Resume S${resumeSeason}E${resumeEpisode} (${formatDuration(resumeTime)})`
                        : `Resume (${formatDuration(resumeTime)})`;
                    streamBtn.innerHTML = `
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg>
                        <span>${label}</span>
                    `;
                    streamBtn.className = 'btn btn-primary btn-block';
                    streamBtn.style.background = '';
                    streamBtn.onclick = () => {
                        closeDetailModal(true);
                        if (hasSeries) {
                            playDetailEpisode(subjectId, resumeSeason, resumeEpisode, resumeTime);
                        } else {
                            quickPlay(subjectId, d.title, resumeTime);
                        }
                    };
                } else {
                    const label = hasSeries ? `Play S${resumeSeason}E${resumeEpisode}` : 'Stream Now';
                    streamBtn.innerHTML = `
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg>
                        <span>${label}</span>
                    `;
                    streamBtn.className = 'btn btn-primary btn-block';
                    streamBtn.style.background = '';
                    streamBtn.onclick = () => {
                        closeDetailModal(true);
                        if (hasSeries) {
                            playDetailEpisode(subjectId, resumeSeason, resumeEpisode);
                        } else {
                            quickPlay(subjectId, d.title);
                        }
                    };
                }
            }
        }

        if (trailerBtn) {
            if (!d.coming_soon && d.trailer_url) {
                trailerBtn.style.display = 'block';
                trailerBtn.onclick = () => {
                    playTrailer(d.trailer_url, d.title || 'Movie', d.cover);
                };
            } else {
                trailerBtn.style.display = 'none';
            }
        }

        // Available Subtitles block
        const subsEl = document.getElementById('detailSubtitlesText');
        const subsBlock = document.getElementById('detailSubtitlesBlock');
        if (subsEl && d.subtitles_available) {
            subsEl.textContent = d.subtitles_available;
            if (subsBlock) subsBlock.style.display = 'block';
        } else if (subsBlock) subsBlock.style.display = 'none';

        // Set activeMediaMeta so the player ribbon has all data when playback starts
        activeMediaMeta = {
            ...d,
            seasons: (seasons && seasons.length > 0) ? seasons : (d.seasons || [])
        };
        currentPlayingSubjectId = subjectId;

        if (hasSeries) {
            const sc = document.getElementById('detailSeriesContainer');
            sc.style.display = 'block';
            document.getElementById('detailSeasonTabs').innerHTML = seasons.map(s => `
                <button class="season-tab-btn ${s.season === resumeSeason ? 'active' : ''}" onclick="selectDetailSeason('${subjectId}', ${s.season}, ${s.episode_count}, this)">
                    Season ${s.season}
                </button>`).join('');
            currentSeason = resumeSeason;
            currentEpisode = resumeEpisode;
            const curSeObj = seasons.find(s => s.season === resumeSeason) || seasons[0];
            renderDetailEpisodes(subjectId, resumeSeason, curSeObj.episode_count, resumeEpisode);
        }

    } catch (err) {
        console.warn('[openDetailsModal] Error:', err.message);
        // Retry once after a short delay (network hiccup)
        const retryAfter = 1500;
        document.getElementById('detailTitleText').textContent = 'Retrying…';
        await new Promise(res => setTimeout(res, retryAfter));
        try {
            _detailCache.delete(String(subjectId)); // clear stale cache entry before retry
            const d2 = await _fetchDetail(subjectId);
            if (d2 && d2.title) {
                // Re-invoke with fresh data
                document.getElementById('detailTitleText').textContent = d2.title;
                document.getElementById('detailPlotText').textContent = d2.description || 'No synopsis available.';
                activeDetailItem = { subject_id: subjectId, title: d2.title, cover: d2.cover, type: d2.type || 'Movie' };
                const streamBtn = document.getElementById('detailStreamBtn');
                if (streamBtn) {
                    streamBtn.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg><span>Stream Now</span>`;
                    streamBtn.className = 'btn btn-primary btn-block';
                    streamBtn.onclick = () => { closeDetailModal(true); quickPlay(subjectId, d2.title); };
                }
                showToast('Title loaded', 'success');
                return;
            }
        } catch { /* retry failed */ }
        document.getElementById('detailTitleText').textContent = 'Title Unavailable';
        document.getElementById('detailPlotText').textContent = 'Could not load metadata. Tap Stream Now below to try playing directly, or search for another title.';
        // Still offer a play button so the user isn't stuck
        const streamBtnFallback = document.getElementById('detailStreamBtn');
        if (streamBtnFallback) {
            streamBtnFallback.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg><span>Try Stream Anyway</span>`;
            streamBtnFallback.className = 'btn btn-primary btn-block';
            streamBtnFallback.onclick = () => { closeDetailModal(true); quickPlay(subjectId, 'Unknown Title'); };
        }
        showToast('Metadata unavailable — you can still try streaming', 'warning');
    }
}

function playTrailer(trailerUrl, title, poster) {
    if (!trailerUrl) {
        showToast('Trailer not available for this title', 'error');
        return;
    }
    const trailerStream = {
        url: trailerUrl,
        quality: 'Trailer (HD)',
        format: 'MP4',
        codec: 'H.264',
        size_mb: 0
    };
    activeMediaMeta = {
        title: `${title} (Official Trailer)`,
        cover: poster
    };
    activeStreamList = [trailerStream];
    closeDetailModal(true);
    playInCinemaModal(encodeURIComponent(JSON.stringify(trailerStream)));
    showToast(`Playing trailer: ${title}`);
}

function selectDetailSeason(subjectId, seasonNum, epCount, btn) {
    document.querySelectorAll('#detailSeasonTabs .season-tab-btn').forEach(b => b.classList.remove('active'));
    if (btn) btn.classList.add('active');
    // Update currentSeason and reset episode to 1 so playDetailEpisode uses the correct season
    currentSeason = seasonNum;
    currentEpisode = 1;
    renderDetailEpisodes(subjectId, seasonNum, epCount, 1);
}

function renderDetailEpisodes(subjectId, seasonNum, epCount, activeEp = 1) {
    const grid = document.getElementById('detailEpisodesGrid');
    let html = '';
    for (let i = 1; i <= epCount; i++) {
        const isActive = i === activeEp;
        html += `
            <div class="episode-btn ${isActive ? 'active' : ''}" onclick="playDetailEpisode('${subjectId}', ${seasonNum}, ${i})">
                <span class="ep-num">Ep ${i}</span>
                <span class="ep-res-badge">
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg>
                </span>
            </div>`;
    }
    grid.innerHTML = html;
    // Auto-scroll active episode button into view
    if (grid && activeEp > 1) {
        const activeBtn = grid.querySelector('.episode-btn.active');
        if (activeBtn) activeBtn.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    }
}

async function playDetailEpisode(subjectId, seasonNum, episodeNum, seekTime = 0) {
    const sNum = Number(seasonNum || 1);
    const eNum = Number(episodeNum || 1);

    if (seekTime <= 0) {
        const saved = getLastWatchedProgress(subjectId);
        if (saved && Number(saved.season) === sNum && Number(saved.episode) === eNum && saved.currentTime > 15) {
            seekTime = saved.currentTime;
        }
    }

    // Update active state in detail modal grid if open
    const detailGrid = document.getElementById('detailEpisodesGrid');
    if (detailGrid) {
        detailGrid.querySelectorAll('.episode-btn').forEach((btn, idx) => {
            btn.classList.toggle('active', idx + 1 === eNum);
        });
    }

    closeDetailModal(true);
    currentPlayingSubjectId = subjectId;
    currentSeason = sNum;
    currentEpisode = eNum;
    showToast(`Loading S${sNum}E${eNum}…`);

    // Immediately record progress so returning to detail screen remembers this episode
    try {
        const continueList = getContinueWatching().filter(i => String(i.subject_id) !== String(subjectId));
        const titleToSave = (activeDetailItem && activeDetailItem.title) || 'TV Series';
        const coverToSave = (activeDetailItem && activeDetailItem.cover) || null;
        continueList.unshift({
            subject_id: String(subjectId),
            title: titleToSave,
            cover: coverToSave,
            currentTime: Math.floor(seekTime || 0),
            duration: 0,
            progress: 0,
            season: sNum,
            episode: eNum,
            savedAt: Date.now()
        });
        localStorage.setItem('moviebox_continue', JSON.stringify(continueList.slice(0, 30)));
    } catch { }

    // Reset playback server state for the new episode so stale URLs from previous episodes are never reused
    activeFallbackServers = [];
    _testedServersList = [];
    currentSelectedServer = 'direct';

    // Reset iframe immediately to prevent old episode audio/video from playing
    const iframe = document.getElementById('cinemaIframe');
    if (iframe) {
        iframe.src = 'about:blank';
        iframe.style.display = 'none';
    }

    // Show loading overlay
    const loadingState = document.getElementById('playerLoadingState');
    const errorState = document.getElementById('playerErrorState');
    if (loadingState) loadingState.style.display = 'flex';
    if (errorState) errorState.style.display = 'none';

    // Open player modal immediately so user sees loading state
    const modal = document.getElementById('playerModal');
    if (modal) {
        modal.style.display = '';
        modal.classList.add('active');
        document.body.style.overflow = 'hidden';
    }

    // Kick off ad pre-roll if eligible while streams fetch in background
    let adDoneResolve;
    const adDonePromise = new Promise(res => { adDoneResolve = res; });
    if (typeof AdEngine !== 'undefined') {
        AdEngine.runPrerollIfEligible(() => adDoneResolve());
    } else {
        adDoneResolve();
    }

    // Concurrently fetch streams, captions, and details in parallel for instant load time
    const detailPath = (activeMediaMeta && activeMediaMeta.detail_path) ? activeMediaMeta.detail_path : '';
    const streamEndpoint = `/api/stream/${subjectId}?se=${sNum}&ep=${eNum}${detailPath ? '&detail_path=' + encodeURIComponent(detailPath) : ''}`;

    const metaPromise = (!activeMediaMeta || String(activeMediaMeta.subject_id) !== String(subjectId))
        ? fetch(`/detail/${subjectId}`).then(r => r.json()).catch(() => null)
        : Promise.resolve(activeMediaMeta);

    try {
        const streamPromise = fetch(streamEndpoint).then(r => r.json()).catch(() => ({ streams: [] }));
        const captionPromise = fetch(`/api/stream/${subjectId}/captions?se=${sNum}&ep=${eNum}`).then(r => r.json()).catch(() => ({ captions: [] }));

        // Start playback as soon as streamPromise resolves — don't wait for captions/meta/adDonePromise
        const [streamRes, metaRes] = await Promise.all([streamPromise, metaPromise]);

        if (metaRes && metaRes.title) {
            activeMediaMeta = metaRes;
        }

        captionPromise.then(cRes => {
            const caps = (cRes && cRes.captions) ? cRes.captions : [];
            if (caps.length > 0) {
                activeCaptionList = caps;
                try { renderSettingsSubsList(activeCaptionList); } catch { }
                const eng = caps.find(c => (c.language || '').toLowerCase().includes('eng')) || caps[0];
                if (eng && eng.url && !currentSelectedCaption) {
                    currentSelectedCaption = eng.url;
                    try { changePlayerSubtitle(eng.url); } catch { }
                }
            }
        }).catch(() => { });

        const rawStreams = streamRes.streams || [];
        const streams = rawStreams.filter(s => !isNoticeStream(s));
        activeStreamList = streams.length > 0 ? streams : rawStreams;
        activeCaptionList = [];

        // Merge dubs from stream + meta, always keep the longest list
        const _epSDubs = streamRes.dubs || [];
        const _epMDubs = (metaRes && metaRes.dubs) ? metaRes.dubs : [];
        const _epBest = (_epSDubs.length >= _epMDubs.length && _epSDubs.length > 0) ? _epSDubs : (_epMDubs.length > 0 ? _epMDubs : []);
        if (_epBest.length > (activeDubsList || []).length) {
            activeDubsList = _epBest;
            currentTitleDubs = _epBest;
        }

        if (!activeMediaMeta) {
            activeMediaMeta = {
                subject_id: subjectId,
                title: streamRes.title || 'Series',
                cover: streamRes.cover,
                type: 'Series'
            };
        }

        // ─── RESOLVE S1 DIRECT STREAMS CLIENT-SIDE IF VPS RETURNED 0 STREAMS ───
        if (activeStreamList.length === 0) {
            const clientDetailPath = streamRes.detail_path || detailPath || (activeMediaMeta && activeMediaMeta.detail_path) || '';
            const clientToken = streamRes.token || '';
            const clientStreams = await clientResolveDirectStreams(subjectId, sNum, eNum, clientDetailPath, clientToken);
            if (clientStreams && clientStreams.length > 0) {
                activeStreamList = clientStreams;
            }
        }

        // 1. Direct stream available — always prefer direct stream!
        if (activeStreamList.length > 0) {
            const playableStreams = activeStreamList.filter(s => s && s.format !== 'DASH' && !s.url.includes('.mpd'));
            const streamToPlay = playableStreams.find(s => (s.quality === '1080p' || s.quality === '720p') && (!s.codec || s.codec.toLowerCase().includes('h264')))
                || playableStreams.find(s => s.quality === '1080p')
                || playableStreams.find(s => s.quality === '720p')
                || (playableStreams.length > 0 ? playableStreams[0] : activeStreamList[0]);
            currentSelectedServer = 'direct';

            _testedServersList = [{ id: 'direct', name: '⚡ S1 Direct (1080p Ultra HD)', status: 'healthy', latency_ms: 0, type: 'direct', stream_meta: streamToPlay }];
            renderSettingsServerList(_testedServersList, 'direct');

            playInCinemaModal(encodeURIComponent(JSON.stringify(streamToPlay)), seekTime);
            renderPlayerSeriesRibbon();

            adDonePromise.then(() => {
                if (loadingState) loadingState.style.display = 'none';
                ensurePlaybackStarted(seekTime);
            });

            // Load backup servers in background (non-blocking)
            if (activeMediaMeta && activeMediaMeta.title) {
                const year = (activeMediaMeta.release_date) ? activeMediaMeta.release_date.slice(0, 4) : '';
                setTimeout(() => _loadFallbackServersInBackground(subjectId, activeMediaMeta.title, year, true, sNum, eNum), 3000);
            }
        } else {
            // 2. No direct streams — fetch fresh backup servers for this EXACT season & episode
            showToast(`Loading backup server for S${sNum}E${eNum}…`, 'info');
            const title = (activeMediaMeta && activeMediaMeta.title) || streamRes.title || 'Series';
            const year = (activeMediaMeta && activeMediaMeta.release_date) ? activeMediaMeta.release_date.slice(0, 4) : '';

            try {
                const params = new URLSearchParams({
                    title,
                    year: year || '',
                    is_series: 'true',
                    season: sNum,
                    episode: eNum,
                    subject_id: subjectId
                });
                const fbRes = await fetch(`/api/fallback-sources?${params.toString()}`).then(r => r.json());
                activeFallbackServers = fbRes.servers || [];

                if (activeFallbackServers.length > 0) {
                    _testedServersList = [
                        { id: 'direct', name: 'Server 1 (Direct 1080p)', status: 'failed', type: 'direct' },
                        ...activeFallbackServers.map(s => ({ ...s, status: 'healthy' }))
                    ];
                    renderSettingsServerList(_testedServersList, activeFallbackServers[0].id);
                    playInCinemaModal(null, seekTime, activeFallbackServers[0]);
                    renderPlayerSeriesRibbon();
                } else {
                    if (errorState) errorState.style.display = 'flex';
                    showToast(`No streams available for S${sNum}E${eNum}`, 'error');
                }
            } catch {
                if (errorState) errorState.style.display = 'flex';
                showToast(`Failed to load backup streams for S${sNum}E${eNum}`, 'error');
            }
        }
    } catch (err) {
        if (loadingState) loadingState.style.display = 'none';
        if (errorState) errorState.style.display = 'flex';
        showToast(`Error: ${err.message}`, 'error');
    }
}

function closeDetailModal(isTransitionToPlay = false) {
    const modal = document.getElementById('detailModal');
    if (modal) {
        modal.classList.remove('active');
        modal.style.display = 'none';
    }
    document.body.style.overflow = '';
    if (!isTransitionToPlay && typeof AdEngine !== 'undefined') {
        AdEngine.showExitInterstitial();
    }
}

// ─── API PLAYGROUND ───────────────────────────────────────────────────────────
function renderApiPlayground() {
    const tbody = document.getElementById('apiEndpointsTableBody');
    if (!tbody) return;
    tbody.innerHTML = API_ENDPOINTS.map(ep => `
        <tr>
            <td><span class="method-tag">${ep.method}</span></td>
            <td><span class="endpoint-url">${ep.path}</span></td>
            <td style="color:var(--text-secondary)">${ep.desc}</td>
            <td style="font-family:var(--font-mono);font-size:11px;color:var(--violet)">${ep.example}</td>
            <td>
                <button class="btn btn-ghost btn-sm" onclick="inspectApiEndpoint('${ep.example}')">Inspect</button>
                <a class="btn btn-ghost btn-sm" href="${ep.example}" target="_blank">Open</a>
            </td>
        </tr>`).join('');
}

async function inspectApiEndpoint(path) {
    const titleEl = document.getElementById('inspectorTitle');
    const codeEl = document.getElementById('inspectorCode');
    titleEl.textContent = `Inspector — ${path}`;
    codeEl.textContent = `// Loading ${path}…`;
    try {
        const res = await fetch(path);
        const data = await res.json();
        codeEl.textContent = JSON.stringify(data, null, 2);
    } catch (err) {
        codeEl.textContent = `// Error: ${err.message}`;
    }
}

function copyInspectorJson() {
    const code = document.getElementById('inspectorCode').textContent;
    navigator.clipboard.writeText(code).then(() => showToast('JSON copied!'));
}

// ─── KEYBOARD SHORTCUTS ───────────────────────────────────────────────────────
function openShortcutsModal() {
    const m = document.getElementById('shortcutsModal');
    if (m) m.classList.add('active');
}

function closeShortcutsModal() {
    const m = document.getElementById('shortcutsModal');
    if (m) m.classList.remove('active');
}

function initKeyboardShortcuts() {
    document.addEventListener('keydown', (e) => {
        const shortcutsModal = document.getElementById('shortcutsModal');
        const playerModal = document.getElementById('playerModal');
        const detailModal = document.getElementById('detailModal');

        if (e.key === 'Escape') {
            if (shortcutsModal && shortcutsModal.classList.contains('active')) {
                closeShortcutsModal();
                return;
            }
            if (playerModal && playerModal.classList.contains('active')) {
                closePlayerModal();
                return;
            }
            if (detailModal && detailModal.classList.contains('active')) {
                closeDetailModal();
                return;
            }
            return;
        }

        const isInput = document.activeElement &&
            (document.activeElement.tagName === 'INPUT' || document.activeElement.tagName === 'SELECT' || document.activeElement.tagName === 'TEXTAREA');

        if (!isInput) {
            if (e.key === '?' || (e.key === '/' && e.shiftKey)) {
                e.preventDefault();
                openShortcutsModal();
                return;
            }
            if (e.key === '/' && !e.shiftKey) {
                e.preventDefault();
                const searchInput = document.getElementById('globalSearchInput');
                if (searchInput) {
                    searchInput.focus();
                    searchInput.select();
                }
                return;
            }
        }

        if (playerModal && playerModal.classList.contains('active') && plyrInstance && !isInput) {
            if (e.key === ' ' || e.key === 'k' || e.key === 'K') {
                e.preventDefault();
                plyrInstance.togglePlay();
            } else if (e.key === 'f' || e.key === 'F') {
                e.preventDefault();
                plyrInstance.fullscreen.toggle();
            } else if (e.key === 'm' || e.key === 'M') {
                e.preventDefault();
                plyrInstance.muted = !plyrInstance.muted;
            } else if (e.key === 'ArrowRight') {
                e.preventDefault();
                plyrInstance.forward(10);
            } else if (e.key === 'ArrowLeft') {
                e.preventDefault();
                plyrInstance.rewind(10);
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                plyrInstance.volume = Math.min(1, plyrInstance.volume + 0.1);
                showToast(`Volume: ${Math.round(plyrInstance.volume * 100)}%`);
            } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                plyrInstance.volume = Math.max(0, plyrInstance.volume - 0.1);
                showToast(`Volume: ${Math.round(plyrInstance.volume * 100)}%`);
            } else if (e.key === 'c' || e.key === 'C') {
                e.preventDefault();
                plyrInstance.toggleCaptions();
            } else if (e.key === 'n' || e.key === 'N') {
                // Next episode shortcut
                if (currentEpisode > 0) {
                    e.preventDefault();
                    playNextEpisode();
                }
            } else if (/^[0-9]$/.test(e.key) && plyrInstance.duration > 0) {
                // 0-9 keys seek to % of video
                e.preventDefault();
                const pct = parseInt(e.key) / 10;
                plyrInstance.currentTime = plyrInstance.duration * pct;
                showToast(`Seeking to ${e.key}0%`);
            }
        }
    });
}

// ─── TOAST ────────────────────────────────────────────────────────────────────
function showToast(message, type = '') {
    const container = document.getElementById('toastContainer');
    if (!container) return;
    // Limit to at most 2 toasts simultaneously to eliminate popup spam
    while (container.children.length >= 2) {
        container.removeChild(container.firstChild);
    }
    const toast = document.createElement('div');
    toast.className = 'toast' + (type ? ` ${type}` : '');
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(() => {
        toast.style.opacity = '0';
        setTimeout(() => toast.remove(), 300);
    }, 2800);
}

// ─── HELPERS ──────────────────────────────────────────────────────────────────
function escapeHtml(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function escapeAttr(str) {
    if (!str) return '';
    return String(str).replace(/'/g, "\\'").replace(/"/g, '\\"');
}

// ─── USER REQUEST & BROKEN STREAM REPORT MODAL ────────────────────────────────
function setRequestModalKind(kind) {
    const norm = kind === 'broken_stream' ? 'broken_stream' : 'request';
    const inp = document.getElementById('reqKindInput');
    if (inp) inp.value = norm;
    const bReq = document.getElementById('reqKindBtn-request');
    const bBrk = document.getElementById('reqKindBtn-broken_stream');
    if (bReq && bBrk) {
        if (norm === 'request') {
            bReq.style.background = '#0284c7'; bReq.style.color = '#fff';
            bBrk.style.background = 'rgba(255,255,255,0.05)'; bBrk.style.color = '#cbd5e1';
        } else {
            bBrk.style.background = '#dc2626'; bBrk.style.color = '#fff';
            bReq.style.background = 'rgba(255,255,255,0.05)'; bReq.style.color = '#cbd5e1';
        }
    }
}

function openRequestReportModal(kind = 'request', prefill = {}) {
    const modal = document.getElementById('requestReportModal');
    if (!modal) return;
    setRequestModalKind(kind);
    document.getElementById('reqTitleInput').value = prefill.title || '';
    document.getElementById('reqSubjectIdInput').value = prefill.subject_id || '';
    document.getElementById('reqServerInput').value = prefill.server || '';
    document.getElementById('reqSeasonInput').value = prefill.season || '';
    document.getElementById('reqEpisodeInput').value = prefill.episode || '';
    document.getElementById('reqNotesInput').value = prefill.notes || '';
    const mt = document.getElementById('reqMediaTypeInput');
    if (mt && prefill.media_type) mt.value = prefill.media_type;
    modal.style.display = 'flex';
}

function closeRequestReportModal() {
    const modal = document.getElementById('requestReportModal');
    if (modal) modal.style.display = 'none';
}

function reportCurrentPlayingStream() {
    const title = (activeMediaMeta && activeMediaMeta.title) || document.getElementById('playerHeaderTitle')?.textContent || '';
    const isSport = String(currentPlayingSubjectId || '').startsWith('sport_');
    const isSeries = !isSport && (currentSeason > 0 || currentEpisode > 0);
    openRequestReportModal('broken_stream', {
        title: title.trim(),
        subject_id: currentPlayingSubjectId || '',
        server: currentSelectedServer || '',
        season: isSeries ? currentSeason : '',
        episode: isSeries ? currentEpisode : '',
        media_type: isSport ? 'Live Sport' : (isSeries ? 'TV Series' : 'Movie'),
        notes: ''
    });
}

async function submitUserRequestForm(e) {
    e.preventDefault();
    const btn = document.getElementById('reqSubmitBtn');
    const title = (document.getElementById('reqTitleInput')?.value || '').trim();
    if (!title) return;
    const payload = {
        kind: document.getElementById('reqKindInput')?.value || 'request',
        title,
        media_type: document.getElementById('reqMediaTypeInput')?.value || 'Movie',
        season: parseInt(document.getElementById('reqSeasonInput')?.value || '0', 10) || 0,
        episode: parseInt(document.getElementById('reqEpisodeInput')?.value || '0', 10) || 0,
        subject_id: document.getElementById('reqSubjectIdInput')?.value || '',
        server: document.getElementById('reqServerInput')?.value || '',
        notes: (document.getElementById('reqNotesInput')?.value || '').trim(),
        platform: 'web'
    };
    if (btn) { btn.disabled = true; btn.textContent = 'Submitting…'; }
    try {
        const res = await fetch('/api/requests/submit', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || 'Submission failed');
        showToast(data.message || 'Submitted! Thank you.', 'success');
        closeRequestReportModal();
    } catch (err) {
        showToast(`Failed: ${err.message}`, 'error');
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = 'Submit'; }
    }
}
