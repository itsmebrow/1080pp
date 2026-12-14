import { BASE } from './api';

export interface AdmobPolicyConfig {
  cold_start_grace_seconds: number;
  interstitial_min_gap_seconds: number;
  interstitial_max_per_session: number;
  interstitial_debounce_ms: number;
  banner_refresh_seconds: number;
  player_ads_allowed: boolean;
  live_sports_preroll_only: boolean;
  kids_mode_no_midroll_under_seconds: number;
  ump_consent_required: boolean;
  privacy_policy_url: string;
  backfill_network: string;
  high_cpm_formats_only?: boolean;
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
    rewarded_unlock_unit_id: string;
    test_device_ids?: string[];
    policy: AdmobPolicyConfig;
  };
}

const APP_LAUNCH_AT_MS = Date.now();
let cachedConfig: RemoteAdConfig | null = null;
let lastInterstitialAtMs = 0;
let sessionInterstitialCount = 0;
let sdkInitialized = false;
let loadedInterstitial: any = null;
let loadedRewarded: any = null;

function getNativeAdsModule(): any {
  try {
    return require('react-native-google-mobile-ads');
  } catch {
    return null;
  }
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
      rewarded_unlock_unit_id: 'ca-app-pub-4732615026257391/5071016666',
      policy: {
        cold_start_grace_seconds: 5,
        interstitial_min_gap_seconds: 180,
        interstitial_max_per_session: 6,
        interstitial_debounce_ms: 400,
        banner_refresh_seconds: 60,
        player_ads_allowed: false,
        live_sports_preroll_only: true,
        kids_mode_no_midroll_under_seconds: 300,
        ump_consent_required: true,
        privacy_policy_url: 'https://movieverse.click/privacy',
        backfill_network: 'admob_high_cpm_only',
        high_cpm_formats_only: true,
        rewarded_enabled: true,
        interstitial_enabled: true,
        adaptive_banner_enabled: true,
      },
    },
  };
}

export async function initMobileAdsWithConsent(): Promise<void> {
  if (sdkInitialized) return;
  const cfg = await getAdConfig();
  if (!cfg.enabled || !cfg.admob?.enabled) return;
  const gma = getNativeAdsModule();
  if (!gma) return;

  try {
    const mobileAds = gma.default;
    const { AdsConsent } = gma;
    if (AdsConsent && cfg.admob.policy?.ump_consent_required !== false) {
      try {
        const info = await AdsConsent.requestInfoUpdate();
        if (info?.isConsentFormAvailable) {
          await AdsConsent.loadAndShowConsentFormIfRequired();
        }
      } catch {
        // Proceed if non-EEA or offline
      }
    }
    if (cfg.admob.test_device_ids?.length && mobileAds().setRequestConfiguration) {
      await mobileAds().setRequestConfiguration({
        testDeviceIdentifiers: cfg.admob.test_device_ids,
      });
    }
    await mobileAds().initialize();
    sdkInitialized = true;
    preloadHighCpmInterstitial(cfg);
    preloadRewardedUnlock(cfg);
  } catch {
    // Native module unavailable in Expo Go
  }
}

export function preloadHighCpmInterstitial(cfg: RemoteAdConfig): void {
  const gma = getNativeAdsModule();
  if (!gma || !sdkInitialized || loadedInterstitial) return;
  const unitId = cfg.admob?.interstitial_transition_unit_id;
  if (!unitId) return;
  try {
    const { InterstitialAd, AdEventType } = gma;
    const ad = InterstitialAd.createForAdRequest(unitId, { requestNonPersonalizedAdsOnly: false });
    ad.addAdEventListener(AdEventType.LOADED, () => {
      loadedInterstitial = ad;
    });
    ad.addAdEventListener(AdEventType.CLOSED, () => {
      loadedInterstitial = null;
      preloadHighCpmInterstitial(cfg);
    });
    ad.addAdEventListener(AdEventType.ERROR, () => {
      loadedInterstitial = null;
    });
    ad.load();
  } catch {}
}

export function preloadRewardedUnlock(cfg: RemoteAdConfig): void {
  const gma = getNativeAdsModule();
  if (!gma || !sdkInitialized || loadedRewarded) return;
  const unitId = cfg.admob?.rewarded_unlock_unit_id;
  if (!unitId) return;
  try {
    const { RewardedAd, RewardedAdEventType, AdEventType } = gma;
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
    });
    ad.load();
  } catch {}
}

export function isPastColdStartGrace(cfg: RemoteAdConfig): boolean {
  const graceSec = Math.max(5, cfg.admob?.policy?.cold_start_grace_seconds ?? 5);
  return Date.now() - APP_LAUNCH_AT_MS >= graceSec * 1000;
}

export function canShowBrowseBanner(cfg: RemoteAdConfig, isPlayerActive: boolean): boolean {
  if (!cfg.enabled || !cfg.admob?.enabled) return false;
  if (cfg.admob.policy?.adaptive_banner_enabled === false) return false;
  if (isPlayerActive && !(cfg.admob.policy?.player_ads_allowed ?? false)) return false;
  return isPastColdStartGrace(cfg);
}

export type TransitionReason = 'episode_end' | 'player_exit' | 'series_switch';

export function canShowTransitionInterstitial(
  cfg: RemoteAdConfig,
  _reason: TransitionReason,
  isSpinnerVisible: boolean
): boolean {
  if (isSpinnerVisible) return false;
  if (!cfg.enabled || !cfg.admob?.enabled) return false;
  if (cfg.admob.policy?.interstitial_enabled === false) return false;
  if (!isPastColdStartGrace(cfg)) return false;
  const maxSession = Math.min(6, cfg.admob.policy?.interstitial_max_per_session ?? 6);
  if (sessionInterstitialCount >= maxSession) return false;
  const minGapMs = Math.max(60, cfg.admob.policy?.interstitial_min_gap_seconds ?? 180) * 1000;
  return Date.now() - lastInterstitialAtMs >= minGapMs;
}

export async function showHighCpmTransitionInterstitial(
  reason: TransitionReason,
  isSpinnerVisible: boolean
): Promise<boolean> {
  const cfg = await getAdConfig();
  if (!canShowTransitionInterstitial(cfg, reason, isSpinnerVisible) || !loadedInterstitial) {
    return false;
  }
  const debounceMs = Math.min(500, Math.max(300, cfg.admob?.policy?.interstitial_debounce_ms ?? 400));
  return new Promise((resolve) => {
    setTimeout(() => {
      if (!loadedInterstitial) return resolve(false);
      try {
        lastInterstitialAtMs = Date.now();
        sessionInterstitialCount += 1;
        loadedInterstitial.show();
        resolve(true);
      } catch {
        resolve(false);
      }
    }, debounceMs);
  });
}

export async function showRewardedUnlock(onEarned: () => void): Promise<boolean> {
  const cfg = await getAdConfig();
  if (!cfg.enabled || !cfg.admob?.enabled || cfg.admob.policy?.rewarded_enabled === false) {
    onEarned();
    return false;
  }
  const gma = getNativeAdsModule();
  if (!gma || !loadedRewarded) {
    onEarned();
    return false;
  }
  try {
    const { RewardedAdEventType } = gma;
    const unsub = loadedRewarded.addAdEventListener(RewardedAdEventType.EARNED_REWARD, () => {
      unsub();
      onEarned();
    });
    loadedRewarded.show();
    return true;
  } catch {
    onEarned();
    return false;
  }
}
