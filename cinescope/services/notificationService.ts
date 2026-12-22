import AsyncStorage from '@react-native-async-storage/async-storage';
import { NativeModules, PermissionsAndroid, Platform } from 'react-native';
import { CONFIG } from '../config';

const SEEN_KEY = '@movieverse_notified_ids_v1';
const LAST_CHECK_KEY = '@movieverse_notif_last_check_v1';
const CHECK_INTERVAL_MS = 30 * 60 * 1000;

async function ensureNotificationPermission(): Promise<void> {
  if (Platform.OS !== 'android' || Platform.Version < 33) return;
  try {
    await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
  } catch {}
}

export async function checkNewReleaseNotifications(): Promise<void> {
  if (Platform.OS !== 'android') return;
  try {
    const now = Date.now();
    const lastStr = await AsyncStorage.getItem(LAST_CHECK_KEY);
    if (lastStr && now - Number(lastStr) < CHECK_INTERVAL_MS) return;
    await AsyncStorage.setItem(LAST_CHECK_KEY, String(now));

    await ensureNotificationPermission();

    const base = CONFIG.APP_URL || 'https://movieverse.click';
    const res = await fetch(`${base}/api/notifications/latest`);
    if (!res.ok) return;
    const data = await res.json();
    const items: Array<{ id: string; title: string; type?: string; message?: string }> = data?.items || [];
    if (!items.length) return;

    const rawSeen = await AsyncStorage.getItem(SEEN_KEY);
    const seenIds: string[] = rawSeen ? JSON.parse(rawSeen) : [];
    const seenSet = new Set(seenIds);

    const downloader = NativeModules.MovieVerseDownloader;
    if (!downloader?.showNewReleaseNotification) return;

    // On first run, notify for the #1 newest blockbuster and mark the rest seen
    const candidates = seenIds.length === 0 ? [items[0]] : items.filter((it) => !seenSet.has(it.id)).slice(0, 2);
    for (let i = 0; i < candidates.length; i++) {
      const it = candidates[i];
      const title = `🔥 New ${it.type || 'Release'}: ${it.title}`;
      const body = it.message || `Now streaming in HD on MovieVerse — tap to watch!`;
      const notifId = 8000 + Math.abs(String(it.id).split('').reduce((a, c) => (a * 31 + c.charCodeAt(0)) | 0, 0) % 1000);
      await downloader.showNewReleaseNotification(title, body, notifId);
    }

    const updated = Array.from(new Set([...items.map((x) => x.id), ...seenIds])).slice(0, 60);
    await AsyncStorage.setItem(SEEN_KEY, JSON.stringify(updated));
  } catch {}
}
