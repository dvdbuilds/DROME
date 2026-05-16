import { DarkTheme, DefaultTheme, ThemeProvider } from '@react-navigation/native';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import 'react-native-reanimated';

import { AppProviders } from '@/components/providers/AppProviders';
import { palette } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { registerBackgroundSync } from '@/services/background/tasks';
import { initSentry } from '@/services/monitoring/sentry';
import { AuthProvider } from '@/utils/AuthContext';
import '@/utils/i18n';

SplashScreen.preventAutoHideAsync();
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

export default function RootLayout() {
  const colorScheme = useColorScheme();

  useEffect(() => {
    void registerBackgroundSync();
  }, []);

  return (
    <AppProviders>
      <AuthProvider>
        <ThemeProvider value={colorScheme === 'dark' ? DarkAppTheme : LightTheme}>
          <Stack screenOptions={{ headerShown: false, animation: 'fade' }} />
          <StatusBar style="auto" />
        </ThemeProvider>
      </AuthProvider>
    </AppProviders>
  );
}
