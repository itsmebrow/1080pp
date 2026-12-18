import React, { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { canRequestAdsNow, canShowBrowseBanner, getAdConfig, logAdEvent, RemoteAdConfig } from '../services/admobPolicy';

interface SafeAdBannerProps {
  placement: 'browse' | 'detail';
  isPlayerActive?: boolean;
  bottomNavHeight?: number;
  isKidsMode?: boolean;
}

function getBannerComponents(): { BannerAd: any; BannerAdSize: any } | null {
  try {
    const mod = require('react-native-google-mobile-ads');
    return { BannerAd: mod.BannerAd, BannerAdSize: mod.BannerAdSize };
  } catch {
    return null;
  }
}

/**
 * Policy-safe Anchored Adaptive AdMob Banner:
 * - Hardcoded fixed height (64px) when active so episode lists & grids NEVER shift under a tap
 * - Collapses to height 0 when banner_enabled=false, player is active, or before consent/grace
 * - Never requests ads before UMP canRequestAds() === true and 5s cold-start grace
 */
export const SafeAdBanner: React.FC<SafeAdBannerProps> = ({
  placement,
  isPlayerActive = false,
  bottomNavHeight = 0,
  isKidsMode = false,
}) => {
  const [cfg, setCfg] = useState<RemoteAdConfig | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    let mounted = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    getAdConfig().then((c) => {
      if (!mounted) return;
      setCfg(c);
      if (c.admob?.policy?.banner_enabled === false || c.admob?.policy?.ads_enabled === false || !c.enabled || !c.admob?.enabled) {
        setVisible(false);
        return;
      }
      const graceMs = Math.max(5, c.admob?.policy?.cold_start_grace_seconds ?? 5) * 1000;
      timer = setTimeout(() => {
        if (mounted) setVisible(canShowBrowseBanner(c, isPlayerActive));
      }, graceMs);
    });
    return () => {
      mounted = false;
      if (timer) clearTimeout(timer);
    };
  }, [isPlayerActive]);

  if (isPlayerActive || !visible || !cfg || !canShowBrowseBanner(cfg, isPlayerActive) || !canRequestAdsNow()) {
    return null;
  }

  const native = getBannerComponents();
  const unitId =
    placement === 'detail'
      ? cfg?.admob?.banner_detail_unit_id
      : cfg?.admob?.banner_browse_unit_id;

  if (!native?.BannerAd || !unitId) return null;

  const reqOpts = isKidsMode
    ? { requestNonPersonalizedAdsOnly: true, tagForChildDirectedTreatment: true, tagForUnderAgeOfConsent: true }
    : { requestNonPersonalizedAdsOnly: false };

  return (
    <View style={[styles.reservedSlot, { marginBottom: bottomNavHeight }]}>
      <native.BannerAd
        unitId={unitId}
        size={native.BannerAdSize.ANCHORED_ADAPTIVE_BANNER}
        requestOptions={reqOpts}
        onAdLoaded={() => logAdEvent({ event: 'ad_impression', placement: `banner_${placement}`, unit_id: unitId })}
        onAdFailedToLoad={() => logAdEvent({ event: 'ad_no_fill', placement: `banner_${placement}`, unit_id: unitId })}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  reservedSlot: {
    height: 64,
    width: '100%',
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: 'transparent',
  },
});
