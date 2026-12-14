import React, { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { canShowBrowseBanner, getAdConfig, RemoteAdConfig } from '../services/admobPolicy';

interface SafeAdBannerProps {
  placement: 'browse' | 'detail';
  isPlayerActive?: boolean;
  bottomNavHeight?: number;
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
 * - Hardcoded fixed height (60px) so episode lists & grids NEVER shift under a tap
 * - Positioned above bottom nav, never overlapping nav or player
 * - Completely hidden during playback and during first 5s cold-start grace
 * - No low-CPM Adsterra/Monetag fallback cards
 */
export const SafeAdBanner: React.FC<SafeAdBannerProps> = ({
  placement,
  isPlayerActive = false,
  bottomNavHeight = 0,
}) => {
  const [cfg, setCfg] = useState<RemoteAdConfig | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    let mounted = true;
    getAdConfig().then((c) => {
      if (!mounted) return;
      setCfg(c);
      const graceMs = Math.max(5, c.admob?.policy?.cold_start_grace_seconds ?? 5) * 1000;
      setTimeout(() => {
        if (mounted) setVisible(canShowBrowseBanner(c, isPlayerActive));
      }, graceMs);
    });
    return () => {
      mounted = false;
    };
  }, [isPlayerActive]);

  if (isPlayerActive) return null;

  const native = getBannerComponents();
  const unitId =
    placement === 'detail'
      ? cfg?.admob?.banner_detail_unit_id
      : cfg?.admob?.banner_browse_unit_id;

  return (
    <View style={[styles.reservedSlot, { marginBottom: bottomNavHeight }]}>
      {visible && cfg?.enabled && cfg?.admob?.enabled && native?.BannerAd && unitId ? (
        <native.BannerAd
          unitId={unitId}
          size={native.BannerAdSize.ANCHORED_ADAPTIVE_BANNER}
          requestOptions={{ requestNonPersonalizedAdsOnly: false }}
        />
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  reservedSlot: {
    height: 60, // Hardcoded fixed height prevents layout shift under user's finger
    width: '100%',
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: 'transparent',
  },
});
