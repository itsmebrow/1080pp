import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CONFIG } from '../config';
import { getSportsChannels, SportChannel } from '../services/api';
import { SafeAdBanner } from '../components/SafeAdBanner';

function getSportIcon(sportKey: string): keyof typeof Ionicons.glyphMap {
  const k = sportKey.toLowerCase();
  if (k === 'all') return 'globe-outline';
  if (k.includes('football') || k.includes('soccer')) return 'football-outline';
  if (k.includes('basket')) return 'basketball-outline';
  if (k.includes('cricket')) return 'baseball-outline';
  if (k.includes('tennis')) return 'tennisball-outline';
  if (k.includes('motor')) return 'speedometer-outline';
  if (k.includes('mma') || k.includes('fight')) return 'fitness-outline';
  return 'tv-outline';
}

function monogram(name?: string): string {
  const w = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!w.length) return 'TV';
  if (w.length === 1) return w[0].slice(0, 2).toUpperCase();
  return (w[0][0] + w[1][0]).toUpperCase();
}

export default function LiveSportsScreen() {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<any>();
  const [channels, setChannels] = useState<SportChannel[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [statusTab, setStatusTab] = useState<'live' | 'upcoming' | 'channel' | 'all'>('live');
  const [sportFilter, setSportFilter] = useState<string>('all');
  const [query, setQuery] = useState('');

  const fetchData = async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    try {
      const res = await getSportsChannels();
      setChannels(Array.isArray(res?.channels) ? res.channels : []);
    } catch {
      setChannels([]);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    fetchData(false);
  }, []);

  const countsByStatus = useMemo(() => {
    let live = 0, upcoming = 0, channel = 0;
    for (const c of channels) {
      if (c.status === 'live') live++;
      else if (c.status === 'upcoming') upcoming++;
      else channel++;
    }
    return { live, upcoming, channel, all: channels.length };
  }, [channels]);

  const sportCircles = useMemo(() => {
    const map: Record<string, { label: string; count: number }> = {};
    let total = 0;
    for (const c of channels) {
      if (statusTab !== 'all' && c.status !== statusTab) continue;
      total++;
      const label = c.sport || c.group || 'Other';
      const key = label.toLowerCase();
      if (!map[key]) map[key] = { label, count: 0 };
      map[key].count++;
    }
    return [
      { key: 'all', label: 'All', count: total },
      ...Object.entries(map)
        .sort((a, b) => b[1].count - a[1].count)
        .map(([key, v]) => ({ key, label: v.label, count: v.count })),
    ];
  }, [channels, statusTab]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return channels.filter((c) => {
      if (statusTab !== 'all' && c.status !== statusTab) return false;
      if (sportFilter !== 'all' && String(c.sport || c.group || '').toLowerCase() !== sportFilter) return false;
      if (q && !`${c.name} ${c.league || ''} ${c.group || ''}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [channels, statusTab, sportFilter, query]);

  const openMatch = (item: SportChannel) => {
    navigation.navigate('Player', {
      subjectId: `sport_${item.id}`,
      title: item.name,
      isSeries: false,
      type: 'Live Sports',
      cover: item.logo1 || item.poster || '',
    });
  };

  return (
    <View style={[styles.container, { paddingTop: insets.top + 8 }]}>
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <View style={styles.livePulse} />
          <Text style={styles.title}>Live Sports</Text>
        </View>
        <TouchableOpacity onPress={() => fetchData(true)} style={styles.refreshBtn}>
          <Ionicons name="refresh" size={18} color="#e2e8f0" />
        </TouchableOpacity>
      </View>

      <View style={styles.searchWrap}>
        <Ionicons name="search" size={16} color="#64748b" />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search matches, teams, leagues…"
          placeholderTextColor="#64748b"
          style={styles.searchInput}
        />
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.circlesRow}>
        {sportCircles.map((sp) => {
          const active = sportFilter === sp.key;
          return (
            <TouchableOpacity
              key={sp.key}
              style={styles.circleItem}
              onPress={() => setSportFilter(sp.key)}
            >
              <View style={[styles.circleRing, active && styles.circleRingActive]}>
                <Ionicons name={getSportIcon(sp.key)} size={22} color={active ? '#fff' : '#cbd5e1'} />
                {sp.count > 0 && (
                  <View style={styles.badge}>
                    <Text style={styles.badgeText}>{sp.count}</Text>
                  </View>
                )}
              </View>
              <Text style={[styles.circleLabel, active && styles.circleLabelActive]} numberOfLines={1}>
                {sp.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.statusRow}>
        {([
          { id: 'live', label: `Live (${countsByStatus.live})` },
          { id: 'upcoming', label: `Upcoming (${countsByStatus.upcoming})` },
          { id: 'channel', label: `24/7 TV (${countsByStatus.channel})` },
          { id: 'all', label: `All (${countsByStatus.all})` },
        ] as const).map((t) => {
          const active = statusTab === t.id;
          return (
            <TouchableOpacity
              key={t.id}
              style={[styles.statusTab, active && styles.statusTabActive]}
              onPress={() => {
                setStatusTab(t.id);
                setSportFilter('all');
              }}
            >
              <Text style={[styles.statusTabText, active && styles.statusTabTextActive]}>{t.label}</Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={CONFIG.COLORS.accent} />
          <Text style={styles.muted}>Loading live matches…</Text>
        </View>
      ) : (
        <FlatList
          data={filtered}
          keyExtractor={(item) => item.id}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => fetchData(true)} tintColor="#38bdf8" />}
          contentContainerStyle={{ paddingHorizontal: 14, paddingBottom: 16, gap: 10 }}
          ListEmptyComponent={<Text style={[styles.muted, { textAlign: 'center', marginTop: 40 }]}>No matches in this category right now.</Text>}
          renderItem={({ item }) => {
            const isLive = item.status === 'live';
            const t1 = item.team1 || item.name;
            const t2 = item.team2 || '';
            return (
              <TouchableOpacity style={styles.card} activeOpacity={0.85} onPress={() => openMatch(item)}>
                <View style={styles.cardTop}>
                  <View style={styles.leagueWrap}>
                    {!!item.league_logo && <Image source={{ uri: item.league_logo }} style={styles.leagueIcon} />}
                    <Text style={styles.leagueText} numberOfLines={1}>{item.league || item.sport || item.group}</Text>
                  </View>
                  <View style={styles.timeWrap}>
                    {isLive && <View style={styles.liveDot} />}
                    <Text style={[styles.timeText, isLive && styles.timeTextLive]}>
                      {isLive ? `LIVE${item.match_time ? ' · ' + item.match_time : ''}` : (item.match_time || '24/7')}
                    </Text>
                  </View>
                </View>

                {t2 ? (
                  <View style={styles.teamsRow}>
                    <View style={styles.teamSide}>
                      <View style={styles.crest}>
                        {item.logo1 ? <Image source={{ uri: item.logo1 }} style={styles.crestImg} /> : <Text style={styles.mono}>{monogram(t1)}</Text>}
                      </View>
                      <Text style={styles.teamName} numberOfLines={2}>{t1}</Text>
                    </View>
                    <Text style={styles.vsText}>VS</Text>
                    <View style={[styles.teamSide, { flexDirection: 'row-reverse' }]}>
                      <View style={styles.crest}>
                        {item.logo2 ? <Image source={{ uri: item.logo2 }} style={styles.crestImg} /> : <Text style={styles.mono}>{monogram(t2)}</Text>}
                      </View>
                      <Text style={[styles.teamName, { textAlign: 'right' }]} numberOfLines={2}>{t2}</Text>
                    </View>
                  </View>
                ) : (
                  <View style={styles.teamSide}>
                    <View style={styles.crest}>
                      {item.logo1 ? <Image source={{ uri: item.logo1 }} style={styles.crestImg} /> : <Text style={styles.mono}>{monogram(t1)}</Text>}
                    </View>
                    <Text style={styles.teamName} numberOfLines={2}>{t1}</Text>
                  </View>
                )}
              </TouchableOpacity>
            );
          }}
        />
      )}

      <SafeAdBanner placement="browse" isPlayerActive={false} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: CONFIG.COLORS.bg },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, marginBottom: 10 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  livePulse: { width: 9, height: 9, borderRadius: 5, backgroundColor: '#ef4444' },
  title: { color: '#f8fafc', fontSize: 22, fontWeight: '800' },
  refreshBtn: { padding: 8, borderRadius: 20, backgroundColor: 'rgba(255,255,255,0.08)' },
  searchWrap: { flexDirection: 'row', alignItems: 'center', marginHorizontal: 14, marginBottom: 10, paddingHorizontal: 12, height: 40, borderRadius: 12, backgroundColor: '#0f172a', borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)', gap: 8 },
  searchInput: { flex: 1, color: '#f8fafc', fontSize: 13 },
  circlesRow: { paddingHorizontal: 14, gap: 14, paddingBottom: 12 },
  circleItem: { alignItems: 'center', width: 60 },
  circleRing: { width: 50, height: 50, borderRadius: 25, backgroundColor: '#0f172a', borderWidth: 1.5, borderColor: 'rgba(255,255,255,0.14)', alignItems: 'center', justifyContent: 'center' },
  circleRingActive: { borderColor: '#38bdf8', backgroundColor: 'rgba(56,189,248,0.16)' },
  badge: { position: 'absolute', top: -3, right: -3, backgroundColor: '#e50914', borderRadius: 10, minWidth: 18, height: 18, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center', borderWidth: 1.5, borderColor: CONFIG.COLORS.bg },
  badgeText: { color: '#fff', fontSize: 9, fontWeight: '800' },
  circleLabel: { color: '#94a3b8', fontSize: 11, marginTop: 5 },
  circleLabelActive: { color: '#f8fafc', fontWeight: '700' },
  statusRow: { paddingHorizontal: 14, gap: 8, paddingBottom: 12 },
  statusTab: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 10, backgroundColor: '#0b1120', borderWidth: 1, borderColor: 'rgba(255,255,255,0.12)' },
  statusTabActive: { borderColor: '#38bdf8', backgroundColor: 'rgba(56,189,248,0.15)' },
  statusTabText: { color: '#cbd5e1', fontSize: 12, fontWeight: '700' },
  statusTabTextActive: { color: '#fff' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10 },
  muted: { color: '#94a3b8', fontSize: 13 },
  card: { backgroundColor: '#0f172a', borderRadius: 14, padding: 14, borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)' },
  cardTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, gap: 8 },
  leagueWrap: { flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 },
  leagueIcon: { width: 16, height: 16, resizeMode: 'contain' },
  leagueText: { color: '#cbd5e1', fontSize: 11.5, fontWeight: '600', flex: 1 },
  timeWrap: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  liveDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: '#ef4444' },
  timeText: { color: '#94a3b8', fontSize: 11, fontWeight: '700' },
  timeTextLive: { color: '#f87171' },
  teamsRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  teamSide: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 },
  crest: { width: 38, height: 38, borderRadius: 19, backgroundColor: 'rgba(255,255,255,0.06)', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  crestImg: { width: 28, height: 28, resizeMode: 'contain' },
  mono: { color: '#e2e8f0', fontSize: 12, fontWeight: '800' },
  teamName: { flex: 1, color: '#f8fafc', fontSize: 13, fontWeight: '700' },
  vsText: { color: '#64748b', fontSize: 12, fontWeight: '900', paddingHorizontal: 4 },
});
