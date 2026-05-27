import { DarkTheme, DefaultTheme, ThemeProvider } from '@react-navigation/native';
import { Stack, useRouter } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useRef } from 'react';
import 'react-native-reanimated';

import ErrorBoundary from '@/components/ErrorBoundary';
import OfflineBanner from '@/components/OfflineBanner';
import { AppProviders } from '@/components/providers/AppProviders';
import { palette } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { registerBackgroundSync } from '@/services/background/tasks';
import { initSentry, Sentry, setSentryUserContext } from '@/services/monitoring/sentry';
import { AuthProvider, useAuth } from '@/utils/AuthContext';
import { initNotificationListeners } from '@/utils/notifications';
import { initRevenueCat } from '@/utils/subscription';
import { initSyncListeners, restoreCloudData } from '@/utils/sync';
import '@/utils/i18n';

void SplashScreen.preventAutoHideAsync().catch((error) => {
  if (__DEV__) {
    console.warn('[splash] preventAutoHideAsync skipped:', error?.message ?? error);
  }
});
initSentry();

const LightTheme = {
  ...DefaultTheme,
  colors: {
    ...DefaultTheme.colors,
    background: palette.light.background,
    card: palette.light.surface,
    text: palette.light.text,
    border: palette.light.border,
    primary: palette.light.accent,
  },
};

const DarkAppTheme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    background: palette.dark.background,
    card: palette.dark.surface,
    text: palette.dark.text,
    border: palette.dark.border,
    primary: palette.dark.accent,
  },
};

function RootNavigator() {
  const colorScheme = useColorScheme();
  const router = useRouter();
  const { isLoading, profile, user } = useAuth();
  const hasHiddenSplash = useRef(false);

  useEffect(() => {
    void registerBackgroundSync();
    initSyncListeners();
    const cleanupNotifications = initNotificationListeners(router);

    return () => {
      cleanupNotifications?.();
    };
  }, [router]);

  useEffect(() => {
    if (isLoading || !user?.id) {
      if (!isLoading) {
        setSentryUserContext(null);
      }
      return;
    }

    const plan =
      profile?.subscription === 'premium' ||
      profile?.plan === 'premium' ||
      profile?.is_premium === true
        ? 'premium'
        : 'free';
    setSentryUserContext({ id: user.id }, plan);
    void initRevenueCat(user.id);
    void restoreCloudData(user.id);
  }, [isLoading, profile?.is_premium, profile?.plan, profile?.subscription, user?.id]);

  useEffect(() => {
    if (isLoading || hasHiddenSplash.current) {
      return;
    }

    hasHiddenSplash.current = true;
    void SplashScreen.hideAsync().catch((error) => {
      if (__DEV__) {
        console.warn('[splash] hideAsync skipped:', error?.message ?? error);
      }
    });
  }, [isLoading]);

  return (
    <ThemeProvider value={colorScheme === 'dark' ? DarkAppTheme : LightTheme}>
      <Stack screenOptions={{ headerShown: false, animation: 'fade' }} />
      <OfflineBanner />
      <StatusBar style="auto" />
    </ThemeProvider>
  );
}

function RootLayout() {
  return (
    <ErrorBoundary>
      <AppProviders>
        <AuthProvider>
          <RootNavigator />
        </AuthProvider>
      </AppProviders>
    </ErrorBoundary>
  );
}

export default Sentry.wrap(RootLayout);
