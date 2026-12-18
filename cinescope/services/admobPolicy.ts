import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState, BackHandler } from 'react-native';
import { BASE } from './api';

export type InterstitialPlacement = 'live_preroll' | 'player_exit' | 'next_episode';

export interface AdmobPolicyConfig {
  cold_start_grace_seconds: number;
  interstitial_min_gap_seconds: number;
  interstitial_max_per_session: number;
  interstitial_debounce_ms: number;
  player_exit_min_watched_seconds?: number;
  player_exit_enabled?: boolean;
  banner_refresh_seconds: number;
  player_ads_allowed: boolean;
  live_sports_preroll_only: boolean;
  kids_mode_no_midroll_under_seconds: number;
  ump_consent_required: boolean;
  privacy_policy_url: string;
  backfill_network?: string;
  high_cpm_formats_only?: boolean;
  ads_enabled?: boolean;
  interstitials_enabled?: boolean;
  banner_enabled?: boolean;
  rewarded_enabled?: boolean;
  interstitial_enabled?: boolean;
  adaptive_banner_enabled?: boolean;
}

export interface RemoteAdConfig {
  enabled: boolean;
  test_mode?: boolean;
  admob?: {
    enabled: boolean;
    test_mode: boolean;
    app_id: string;
    banner_browse_unit_id: string;
    banner_detail_unit_id: string;
    interstitial_transition_unit_id: string;
    interstitial_live_preroll_unit_id?: string;
    interstitial_player_exit_unit_id?: string;
    interstitial_next_episode_unit_id?: string;
    tv_interstitial_unit_id?: string;
    rewarded_unlock_unit_id: string;
    test_device_ids?: string[];
    policy: AdmobPolicyConfig;
  };
}

const APP_LAUNCH_AT_MS = Date.now(); // Cold-start session boundary (process lifetime)
const DOWNLOAD_PASS_KEY = 'rewarded_download_pass_until_ms';
const DOWNLOAD_PASS_DURATION_MS = 6 * 60 * 60 * 1000; // 6-hour pass

let cachedConfig: RemoteAdConfig | null = null;
let lastInterstitialShownAtMs = 0;
let sessionInterstitialCount = 0; // Reset on cold start only
let sdkInitialized = false;
let consentGranted = false;
let isInterstitialPresenting = false;
let exitEligibleForViewing = true; // Reset to false when next_episode fires so exit doesn't double-fire

const loadedInterstitials: Record<string, any> = {};
let loadedRewarded: any = null;
let requestSampleCounter = 0;

function getNativeAdsModule(): any {
  try {
    return require('react-native-google-mobile-ads');
  } catch {
    return null;
  }
}

export function canRequestAdsNow(): boolean {
  return sdkInitialized && consentGranted;
}

export function logAdEvent(payload: {
  event: 'ad_request' | 'ad_impression' | 'ad_show' | 'ad_no_fill' | 'ad_dismiss';
  placement: string;
  unit_id?: string;
  dismiss_after_ms?: number;
  watched_before_exit_ms?: number;
  next_action?: string;
}): void {
  if (payload.event === 'ad_request') {
    requestSampleCounter += 1;
    if (requestSampleCounter % 10 !== 1) return; // Sample ad_request 1-in-10
  }
  fetch(`${BASE}/api/ads/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ platform: 'mobile', ...payload }),
  }).catch(() => {});
}

export async function getAdConfig(): Promise<RemoteAdConfig> {
  if (cachedConfig) return cachedConfig;
  try {
    const res = await fetch(`${BASE}/api/ads/config`);
    if (res.ok) {
      cachedConfig = await res.json();
      return cachedConfig!;
    }
  } catch {
    // Fallback to safe defaults
  }
  return {
    enabled: true,
    admob: {
      enabled: true,
      test_mode: false,
      app_id: 'ca-app-pub-4732615026257391~9285080492',
      banner_browse_unit_id: 'ca-app-pub-4732615026257391/6016432672',
      banner_detail_unit_id: 'ca-app-pub-4732615026257391/5238024272',
      interstitial_transition_unit_id: 'ca-app-pub-4732615026257391/4771120419',
      interstitial_live_preroll_unit_id: '',
      interstitial_player_exit_unit_id: '',
      interstitial_next_episode_unit_id: '',
      rewarded_unlock_unit_id: 'ca-app-pub-4732615026257391/5071016666',
      policy: {
        cold_start_grace_seconds: 5,
        interstitial_min_gap_seconds: 180,
        interstitial_max_per_session: 10,
        interstitial_debounce_ms: 400,
        player_exit_min_watched_seconds: 180,
        player_exit_enabled: false,
        banner_refresh_seconds: 60,
        player_ads_allowed: false,
        live_sports_preroll_only: true,
        kids_mode_no_midroll_under_seconds: 300,
        ump_consent_required: true,
        privacy_policy_url: 'https://movieverse.click/privacy',
        ads_enabled: true,
        interstitials_enabled: true,
        banner_enabled: true,
        rewarded_enabled: true,
      },
    },
  };
}

function resolveInterstitialUnitId(cfg: RemoteAdConfig, placement: InterstitialPlacement): string {
  const fallback = cfg.admob?.interstitial_transition_unit_id || '';
  if (placement === 'live_preroll') {
    const specific = cfg.admob?.interstitial_live_preroll_unit_id?.trim();
    return specific || fallback;
  }
  if (placement === 'player_exit') {
    const specific = cfg.admob?.interstitial_player_exit_unit_id?.trim();
    return specific || fallback;
  }
  const specific = cfg.admob?.interstitial_next_episode_unit_id?.trim();
  return specific || fallback;
}

export async function initMobileAdsWithConsent(): Promise<void> {
  if (sdkInitialized) return;
  const cfg = await getAdConfig();
  if (!cfg.enabled || !cfg.admob?.enabled || cfg.admob.policy?.ads_enabled === false) return;
  const gma = getNativeAdsModule();
  if (!gma) return;

  try {
    const mobileAds = gma.default;
    const { AdsConsent, MaxAdContentRating } = gma;
    let canRequest = true;
    if (AdsConsent && cfg.admob.policy?.ump_consent_required !== false) {
      try {
        const info = await AdsConsent.requestInfoUpdate();
        if (info?.isConsentFormAvailable) {
          const afterForm = await AdsConsent.loadAndShowConsentFormIfRequired();
          canRequest = afterForm?.canRequestAds !== false;
        } else {
          canRequest = info?.canRequestAds !== false;
        }
      } catch {
        // Non-EEA or offline: check cached status if available
        try {
          const st = await AdsConsent.getConsentInfo?.();
          if (st && st.canRequestAds === false) canRequest = false;
        } catch {}
      }
    }
    consentGranted = canRequest;
    if (!consentGranted) return;

    if (mobileAds().setRequestConfiguration) {
      await mobileAds().setRequestConfiguration({
        maxAdContentRating: MaxAdContentRating?.PG ?? 'PG',
        testDeviceIdentifiers: cfg.admob.test_device_ids || [],
      });
    }
    await mobileAds().initialize();
    sdkInitialized = true;
    preloadInterstitialForPlacement(cfg, 'live_preroll');
    preloadInterstitialForPlacement(cfg, 'next_episode');
    if (cfg.admob.policy?.player_exit_enabled) {
      preloadInterstitialForPlacement(cfg, 'player_exit');
    }
    preloadRewardedUnlock(cfg);
  } catch {
    // Native module unavailable in Expo Go
  }
}

export async function openPrivacyOptionsForm(): Promise<boolean> {
  const gma = getNativeAdsModule();
  if (!gma?.AdsConsent?.showPrivacyOptionsForm) return false;
  try {
    await gma.AdsConsent.showPrivacyOptionsForm();
    return true;
  } catch {
    return false;
  }
}

export function preloadInterstitialForPlacement(
  cfg: RemoteAdConfig,
  placement: InterstitialPlacement,
  isKidsMode = false
): void {
  const gma = getNativeAdsModule();
  if (!gma || !canRequestAdsNow()) return;
  if (cfg.admob?.policy?.interstitials_enabled === false || cfg.admob?.policy?.interstitial_enabled === false) return;
  const unitId = resolveInterstitialUnitId(cfg, placement);
  if (!unitId || loadedInterstitials[unitId]) return;
  try {
    const { InterstitialAd, AdEventType } = gma;
    const reqOpts: any = isKidsMode
      ? { requestNonPersonalizedAdsOnly: true, tagForChildDirectedTreatment: true, tagForUnderAgeOfConsent: true }
      : { requestNonPersonalizedAdsOnly: false };
    logAdEvent({ event: 'ad_request', placement, unit_id: unitId });
    const ad = InterstitialAd.createForAdRequest(unitId, reqOpts);
    ad.addAdEventListener(AdEventType.LOADED, () => {
      loadedInterstitials[unitId] = ad;
    });
    ad.addAdEventListener(AdEventType.ERROR, () => {
      delete loadedInterstitials[unitId];
      logAdEvent({ event: 'ad_no_fill', placement, unit_id: unitId });
    });
    ad.load();
  } catch {}
}

export function preloadRewardedUnlock(cfg: RemoteAdConfig): void {
  const gma = getNativeAdsModule();
  if (!gma || !canRequestAdsNow() || loadedRewarded) return;
  if (cfg.admob?.policy?.rewarded_enabled === false) return;
  const unitId = cfg.admob?.rewarded_unlock_unit_id;
  if (!unitId) return;
  try {
    const { RewardedAd, RewardedAdEventType, AdEventType } = gma;
    logAdEvent({ event: 'ad_request', placement: 'rewarded_download', unit_id: unitId });
    const ad = RewardedAd.createForAdRequest(unitId);
    ad.addAdEventListener(RewardedAdEventType.LOADED, () => {
      loadedRewarded = ad;
    });
    ad.addAdEventListener(AdEventType.CLOSED, () => {
      loadedRewarded = null;
      preloadRewardedUnlock(cfg);
    });
    ad.addAdEventListener(AdEventType.ERROR, () => {
      loadedRewarded = null;
      logAdEvent({ event: 'ad_no_fill', placement: 'rewarded_download', unit_id: unitId });
    });
    ad.load();
  } catch {}
}

export function isPastColdStartGrace(cfg: RemoteAdConfig): boolean {
  const graceSec = Math.max(5, cfg.admob?.policy?.cold_start_grace_seconds ?? 5);
  return Date.now() - APP_LAUNCH_AT_MS >= graceSec * 1000;
}

export function canShowBrowseBanner(cfg: RemoteAdConfig, isPlayerActive: boolean): boolean {
  if (!canRequestAdsNow()) return false;
  if (!cfg.enabled || !cfg.admob?.enabled) return false;
  if (cfg.admob.policy?.ads_enabled === false) return false;
  if (cfg.admob.policy?.banner_enabled === false || cfg.admob.policy?.adaptive_banner_enabled === false) return false;
  if (isPlayerActive && !(cfg.admob.policy?.player_ads_allowed ?? false)) return false;
  return isPastColdStartGrace(cfg);
}

export function resetViewingSessionAdState(): void {
  exitEligibleForViewing = true;
}

/**
 * Single Interstitial Arbiter (priority: live_preroll > player_exit >= 180s > next_episode every 2nd).
 * Stamps cooldown and session cap ON SHOW only (never on no-fill).
 * Suppresses Android hardware back button while an interstitial is mounted.
 */
export async function requestInterstitial(
  placement: InterstitialPlacement,
  context: {
    watchedSeconds?: number;
    episodeIndex?: number;
    isSpinnerVisible?: boolean;
    isKidsMode?: boolean;
  } = {}
): Promise<boolean> {
  if (isInterstitialPresenting || context.isSpinnerVisible) return false;
  const cfg = await getAdConfig();
  if (!canRequestAdsNow()) return false;
  if (!cfg.enabled || !cfg.admob?.enabled) return false;
  const policy = cfg.admob.policy;
  if (policy?.ads_enabled === false || policy?.interstitials_enabled === false || policy?.interstitial_enabled === false) {
    return false;
  }
  if (!isPastColdStartGrace(cfg)) return false;

  if (context.isKidsMode) {
    // Kids mode: max 1 skippable pre-roll, no exit/mid-roll under 5 minutes
    if (placement !== 'live_preroll') return false;
  }

  if (placement === 'player_exit') {
    if (!policy?.player_exit_enabled) return false;
    if (!exitEligibleForViewing) return false;
    const minWatch = policy?.player_exit_min_watched_seconds ?? 180;
    if ((context.watchedSeconds ?? 0) < minWatch) return false;
  }

  if (placement === 'next_episode') {
    const epIdx = context.episodeIndex ?? 0;
    if (epIdx <= 0 || epIdx % 2 !== 0) return false;
  }

  const maxSession = Math.max(1, policy?.interstitial_max_per_session ?? 10);
  if (sessionInterstitialCount >= maxSession) return false;

  const minGapMs = Math.max(60, policy?.interstitial_min_gap_seconds ?? 180) * 1000;
  if (Date.now() - lastInterstitialShownAtMs < minGapMs) return false;

  const unitId = resolveInterstitialUnitId(cfg, placement);
  const ad = unitId ? loadedInterstitials[unitId] : null;
  if (!ad) {
    preloadInterstitialForPlacement(cfg, placement, Boolean(context.isKidsMode));
    return false;
  }

  const gma = getNativeAdsModule();
  const AdEventType = gma?.AdEventType;
  const debounceMs = Math.min(500, Math.max(300, policy?.interstitial_debounce_ms ?? 400));

  return new Promise((resolve) => {
    setTimeout(() => {
      // AppState guard: never show an interstitial if app was backgrounded during debounce
      if (AppState.currentState !== 'active') return resolve(false);
      const liveAd = loadedInterstitials[unitId];
      if (!liveAd || isInterstitialPresenting) return resolve(false);

      isInterstitialPresenting = true;
      const backSub = BackHandler.addEventListener('hardwareBackPress', () => true);
      const shownAt = Date.now();
      let settled = false;
      const cleanup = (wasDismissed: boolean) => {
        if (settled) return;
        settled = true;
        isInterstitialPresenting = false;
        backSub.remove();
        delete loadedInterstitials[unitId];
        preloadInterstitialForPlacement(cfg, placement, Boolean(context.isKidsMode));
        if (wasDismissed) {
          logAdEvent({
            event: 'ad_dismiss',
            placement,
            unit_id: unitId,
            dismiss_after_ms: Date.now() - shownAt,
            watched_before_exit_ms: Math.round((context.watchedSeconds ?? 0) * 1000),
          });
        }
        resolve(true);
      };

      try {
        if (AdEventType?.CLOSED) {
          const unsubClose = liveAd.addAdEventListener(AdEventType.CLOSED, () => {
            unsubClose?.();
            cleanup(true);
          });
        }
        if (AdEventType?.ERROR) {
          const unsubErr = liveAd.addAdEventListener(AdEventType.ERROR, () => {
            unsubErr?.();
            cleanup(false);
          });
        }
        // Stamp cooldown & session counter ON SHOW
        lastInterstitialShownAtMs = Date.now();
        sessionInterstitialCount += 1;
        if (placement === 'next_episode') {
          exitEligibleForViewing = false;
        }
        logAdEvent({
          event: 'ad_show',
          placement,
          unit_id: unitId,
          watched_before_exit_ms: Math.round((context.watchedSeconds ?? 0) * 1000),
        });
        logAdEvent({ event: 'ad_impression', placement, unit_id: unitId });
        liveAd.show();
      } catch {
        cleanup(false);
      }
    }, debounceMs);
  });
}

export async function hasActiveDownloadPass(): Promise<boolean> {
  try {
    const raw = await AsyncStorage.getItem(DOWNLOAD_PASS_KEY);
    return Number(raw || 0) > Date.now();
  } catch {
    return false;
  }
}

export async function showRewardedUnlock(onEarned: () => void, isKidsMode = false): Promise<boolean> {
  if (isKidsMode) {
    onEarned();
    return false;
  }
  if (await hasActiveDownloadPass()) {
    onEarned();
    return false;
  }
  const cfg = await getAdConfig();
  if (
    !canRequestAdsNow() ||
    !cfg.enabled ||
    !cfg.admob?.enabled ||
    cfg.admob.policy?.ads_enabled === false ||
    cfg.admob.policy?.rewarded_enabled === false
  ) {
    onEarned();
    return false;
  }
  const gma = getNativeAdsModule();
  if (!gma || !loadedRewarded) {
    logAdEvent({ event: 'ad_no_fill', placement: 'rewarded_download', unit_id: cfg.admob?.rewarded_unlock_unit_id });
    preloadRewardedUnlock(cfg);
    onEarned(); // Never block user on no-fill
    return false;
  }
  try {
    const { RewardedAdEventType } = gma;
    const unsub = loadedRewarded.addAdEventListener(RewardedAdEventType.EARNED_REWARD, () => {
      unsub?.();
      AsyncStorage.setItem(DOWNLOAD_PASS_KEY, String(Date.now() + DOWNLOAD_PASS_DURATION_MS)).catch(() => {});
      logAdEvent({ event: 'ad_impression', placement: 'rewarded_download', unit_id: cfg.admob?.rewarded_unlock_unit_id });
      onEarned();
    });
    logAdEvent({ event: 'ad_show', placement: 'rewarded_download', unit_id: cfg.admob?.rewarded_unlock_unit_id });
    loadedRewarded.show();
    return true;
  } catch {
    onEarned();
    return false;
  }
}
