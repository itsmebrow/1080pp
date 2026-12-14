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
    policy: AdmobPolicyConfig;
  };
  monetag?: { enabled: boolean; direct_link?: string };
  adsterra?: { enabled: boolean; direct_link?: string };
}

const APP_LAUNCH_AT_MS = Date.now();
let cachedConfig: RemoteAdConfig | null = null;
let lastInterstitialAtMs = 0;
let sessionInterstitialCount = 0;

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
      test_mode: true,
      app_id: 'ca-app-pub-3940256099942544~3347511713',
      banner_browse_unit_id: 'ca-app-pub-3940256099942544/6300978111',
      banner_detail_unit_id: 'ca-app-pub-3940256099942544/6300978111',
      interstitial_transition_unit_id: 'ca-app-pub-3940256099942544/1033173712',
      rewarded_unlock_unit_id: 'ca-app-pub-3940256099942544/5224354917',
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
        backfill_network: 'monetag_adsterra',
      },
    },
  };
}

export function isPastColdStartGrace(cfg: RemoteAdConfig): boolean {
  const graceSec = Math.max(5, cfg.admob?.policy?.cold_start_grace_seconds ?? 5);
  return Date.now() - APP_LAUNCH_AT_MS >= graceSec * 1000;
}

export function canShowBrowseBanner(cfg: RemoteAdConfig, isPlayerActive: boolean): boolean {
  if (!cfg.enabled || !cfg.admob?.enabled) return false;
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
  if (!isPastColdStartGrace(cfg)) return false;
  const maxSession = Math.min(6, cfg.admob.policy?.interstitial_max_per_session ?? 6);
  if (sessionInterstitialCount >= maxSession) return false;
  const minGapMs = Math.max(60, cfg.admob.policy?.interstitial_min_gap_seconds ?? 180) * 1000;
  return Date.now() - lastInterstitialAtMs >= minGapMs;
}

export function scheduleDebouncedTransitionAd(
  cfg: RemoteAdConfig,
  reason: TransitionReason,
  isSpinnerVisible: boolean,
  showFn: () => void
): () => void {
  if (!canShowTransitionInterstitial(cfg, reason, isSpinnerVisible)) {
    return () => {};
  }
  const debounceMs = Math.min(500, Math.max(300, cfg.admob?.policy?.interstitial_debounce_ms ?? 400));
  const timer = setTimeout(() => {
    lastInterstitialAtMs = Date.now();
    sessionInterstitialCount += 1;
    showFn();
  }, debounceMs);
  return () => clearTimeout(timer);
}
