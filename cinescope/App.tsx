import React, { useState, useEffect } from 'react';
import { Platform, PermissionsAndroid, AppState, Text, TextInput } from 'react-native';

// Cap Android/iOS system font scaling so large accessibility fonts never overflow buttons/cards
(Text as any).defaultProps = { ...((Text as any).defaultProps || {}), maxFontSizeMultiplier: 1.15 };
(TextInput as any).defaultProps = { ...((TextInput as any).defaultProps || {}), maxFontSizeMultiplier: 1.15 };
import Ionicons from '@expo/vector-icons/Ionicons';
import { StatusBar } from 'expo-status-bar';
import { NavigationContainer, DefaultTheme } from '@react-navigation/native';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import SplashScreen from './components/SplashScreen';
import HomeScreen from './screens/HomeScreen';
import SearchScreen from './screens/SearchScreen';
import DownloadsScreen from './screens/DownloadsScreen';
import WatchlistScreen from './screens/WatchlistScreen';
import LiveSportsScreen from './screens/LiveSportsScreen';
import SettingsScreen from './screens/SettingsScreen';
import DetailScreen from './screens/DetailScreen';
import PlayerScreen from './screens/PlayerScreen';
import { UpdateModal } from './components/UpdateModal';
import { checkForAppUpdate, cleanupUpdateInstallers, UpdateInfo } from './services/updateService';
import { checkNewReleaseNotifications } from './services/notificationService';
import { initMobileAdsWithConsent } from './services/admobPolicy';
import { api } from './services/api';
import { useDownloads } from './services/downloadService';
import { CONFIG } from './config';
import { useTVDetect } from './hooks/useTVDetect';
import TVApp from './screens/tv/TVApp';

const Tab = createBottomTabNavigator();
const Stack = createNativeStackNavigator();

const NavTheme = {
  ...DefaultTheme,
  colors: {
    ...DefaultTheme.colors,
    background: CONFIG.COLORS.bg,
    card: CONFIG.COLORS.nav,
    border: 'rgba(255,255,255,0.06)',
    text: CONFIG.COLORS.text,
    primary: CONFIG.COLORS.accent,
    notification: CONFIG.COLORS.accent,
  },
};

const TAB_ICONS: Record<
  string,
  { icon: keyof typeof Ionicons.glyphMap; activeIcon: keyof typeof Ionicons.glyphMap }
> = {
  Home:      { icon: 'home-outline',      activeIcon: 'home' },
  Search:    { icon: 'search-outline',    activeIcon: 'search' },
  Sports:    { icon: 'football-outline',  activeIcon: 'football' },
  Downloads: { icon: 'download-outline',  activeIcon: 'download' },
  Watchlist: { icon: 'bookmark-outline',  activeIcon: 'bookmark' },
  Settings:  { icon: 'settings-outline',  activeIcon: 'settings' },
};

function TabIcon({ name, focused }: { name: string; focused: boolean }) {
  const cfg = TAB_ICONS[name] || { icon: 'cube-outline', activeIcon: 'cube' };
  return (
    <Ionicons
      name={focused ? cfg.activeIcon : cfg.icon}
      size={24}
      color={focused ? CONFIG.COLORS.accent : 'rgba(255,255,255,0.35)'}
    />
  );
}

function MainTabs() {
  const { activeCount } = useDownloads();

  return (
    <Tab.Navigator
      backBehavior="history"
      screenOptions={({ route }: { route: any }) => ({
        headerShown: false,
        tabBarStyle: {
          backgroundColor: '#0D0D16',
          borderTopColor: 'rgba(255,255,255,0.06)',
          borderTopWidth: 1,
          height: Platform.OS === 'ios' ? 88 : 64,
          paddingBottom: Platform.OS === 'ios' ? 26 : 10,
          paddingTop: 10,
          elevation: 30,
          shadowColor: '#000',
          shadowOffset: { width: 0, height: -6 },
          shadowOpacity: 0.6,
          shadowRadius: 16,
        },
        tabBarActiveTintColor: CONFIG.COLORS.accent,
        tabBarInactiveTintColor: 'rgba(255,255,255,0.28)',
        tabBarLabelStyle: {
          fontSize: 10,
          fontWeight: '700',
          letterSpacing: 0.4,
          marginTop: 2,
        },
        tabBarIcon: ({ focused }: { focused: boolean }) => (
          <TabIcon name={route.name} focused={focused} />
        ),
      })}
    >
      <Tab.Screen
        name="Home"
        component={HomeScreen}
        options={{ tabBarLabel: 'Discover' }}
      />
      <Tab.Screen
        name="Search"
        component={SearchScreen}
        options={{ tabBarLabel: 'Search' }}
      />
      <Tab.Screen
        name="Sports"
        component={LiveSportsScreen}
        options={{ tabBarLabel: 'Sports' }}
      />
      <Tab.Screen
        name="Downloads"
        component={DownloadsScreen}
        options={{
          tabBarLabel: 'Downloads',
          tabBarBadge: activeCount > 0 ? activeCount : undefined,
          tabBarBadgeStyle: {
            backgroundColor: '#38BDF8',
            color: '#0F172A',
            fontSize: 10,
            fontWeight: '800',
          },
        }}
      />
      <Tab.Screen
        name="Watchlist"
        component={WatchlistScreen}
        options={{ tabBarLabel: 'My List' }}
      />
    </Tab.Navigator>
  );
}

export default function App() {
  const [showSplash, setShowSplash] = useState(true);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const { isTVDevice } = useTVDetect();

  useEffect(() => {
    // Clean up any leftover APK installers from previous in-app updates
    cleanupUpdateInstallers();

    // Pre-fetch home feed immediately while splash animation plays
    api.prefetchFeed();

    // Request notification permission on Android 13+ for download progress notifications
    if (Platform.OS === 'android' && Platform.Version >= 33) {
      PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS
      ).catch(() => {});
    }
    // Check for updates on startup
    const runUpdateCheck = () => {
      checkForAppUpdate().then((info) => {
        if (info && info.available) {
          setUpdateInfo(info);
        }
      });
    };

    runUpdateCheck();
    checkNewReleaseNotifications();

    // Also check when app comes back to foreground
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        cleanupUpdateInstallers();
        runUpdateCheck();
        checkNewReleaseNotifications();
      }
    });

    return () => {
      sub.remove();
    };
  }, []);

  const handleSplashFinish = () => {
    setShowSplash(false);
    checkForAppUpdate().then((info) => {
      if (info && info.available) {
        setUpdateInfo(info);
      }
    });
  };

  useEffect(() => {
    initMobileAdsWithConsent().catch(() => {});
  }, []);

  if (showSplash) {
    return (
      <SafeAreaProvider>
        <StatusBar style="light" />
        <SplashScreen onFinish={handleSplashFinish} />
      </SafeAreaProvider>
    );
  }

  // ─── Android TV / Android Box ─────────────────────────────────
  if (isTVDevice) {
    return <TVApp />;
  }

  // ─── Phone / Tablet ───────────────────────────────────────────

  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <NavigationContainer theme={NavTheme}>
        <Stack.Navigator screenOptions={{ headerShown: false }}>
          <Stack.Screen name="Main" component={MainTabs} />
          <Stack.Screen
            name="Detail"
            component={DetailScreen}
            options={{
              animation: 'slide_from_right',
              gestureEnabled: true,
              animationDuration: 220,
            }}
          />
          <Stack.Screen
            name="Settings"
            component={SettingsScreen}
            options={{
              animation: 'slide_from_right',
              gestureEnabled: true,
              animationDuration: 220,
            }}
          />
          <Stack.Screen
            name="Player"
            component={PlayerScreen}
            options={{
              animation: 'fade',
              gestureEnabled: false,
              animationDuration: 250,
            }}
          />
        </Stack.Navigator>

        {/* In-app update prompt */}
        {updateInfo && (
          <UpdateModal
            updateInfo={updateInfo}
            onDismiss={() => setUpdateInfo(null)}
          />
        )}
      </NavigationContainer>
    </SafeAreaProvider>
  );
}
