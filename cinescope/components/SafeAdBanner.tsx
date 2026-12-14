import React, { useEffect, useState } from 'react';
import { Linking, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { canShowBrowseBanner, getAdConfig, RemoteAdConfig } from '../services/admobPolicy';

interface SafeAdBannerProps {
  placement: 'browse' | 'detail';
  isPlayerActive?: boolean;
  bottomNavHeight?: number;
}

/**
 * Policy-safe anchored banner container:
 * - Hardcoded fixed height (60px) so episode lists & grids NEVER shift under a tap
 * - Positioned above bottom nav, never overlapping nav or player
 * - Completely hidden during playback and during first 5s cold-start grace
 * - Supports AdMob placement IDs + Monetag/Adsterra backfill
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

  // Keep player 100% ad-free during playback
  if (isPlayerActive) return null;

  const unitId =
    placement === 'detail'
      ? cfg?.admob?.banner_detail_unit_id
      : cfg?.admob?.banner_browse_unit_id;
  const backfillUrl = cfg?.adsterra?.direct_link || cfg?.monetag?.direct_link || '';

  return (
    <View style={[styles.reservedSlot, { marginBottom: bottomNavHeight }]}>
      {visible && cfg?.enabled ? (
        <TouchableOpacity
          activeOpacity={0.85}
          onPress={() => {
            if (backfillUrl) Linking.openURL(backfillUrl).catch(() => {});
          }}
          style={styles.innerCard}
        >
          <Text style={styles.badge}>AD</Text>
          <Text style={styles.label} numberOfLines={1}>
            {cfg.admob?.test_mode ? `AdMob Test Banner (${placement})` : 'Sponsored Partner'}
          </Text>
          {!!unitId && <Text style={styles.unitHint}>{unitId.slice(-8)}</Text>}
        </TouchableOpacity>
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
    paddingHorizontal: 12,
    backgroundColor: 'transparent',
  },
  innerCard: {
    height: 50,
    width: '100%',
    borderRadius: 10,
    backgroundColor: 'rgba(15, 23, 42, 0.92)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.08)',
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    gap: 8,
  },
  badge: {
    fontSize: 10,
    fontWeight: '700',
    color: '#fbbf24',
    backgroundColor: 'rgba(251, 191, 36, 0.14)',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  label: {
    flex: 1,
    fontSize: 12,
    color: '#cbd5e1',
  },
  unitHint: {
    fontSize: 10,
    color: '#64748b',
  },
});
