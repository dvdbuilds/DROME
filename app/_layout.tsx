import { DarkTheme, DefaultTheme, ThemeProvider } from '@react-navigation/native';
import { Stack, useRouter } from 'expo-router';
import * as Linking from 'expo-linking';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef } from 'react';
import { AppState, DeviceEventEmitter, NativeModules, Platform } from 'react-native';
import 'react-native-reanimated';

import ErrorBoundary from '@/components/ErrorBoundary';
import OfflineBanner from '@/components/OfflineBanner';
import { AppProviders } from '@/components/providers/AppProviders';
import { palette } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { initSentry, Sentry, setSentryUserContext } from '@/services/monitoring/sentry';
import { AuthProvider, useAuth } from '@/utils/AuthContext';
import { registerBackgroundSync } from '@/utils/backgroundSync';
import { initNotificationListeners } from '@/utils/notifications';
import {
  normalizeQuickCapturePayload,
  parseQuickCaptureDeepLink,
  setPendingQuickCapturePayload,
} from '@/utils/quickCapture';
import {
  classifyExternalCapturePayload,
  setPendingExternalIntake,
} from '@/utils/intakeRouter';
import { initRevenueCat } from '@/utils/subscription';
import { initSyncListeners, restoreCloudData } from '@/utils/sync';
import { completeTask } from '@/utils/taskManager';
import { getLastWidgetHeadlessResult } from '@/utils/widgetHeadlessTask';
import { claimWidgetAction, parseWidgetDeepLink, refreshWidgetSnapshotForUser } from '@/utils/widgetSnapshot';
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
  const handledInitialUrl = useRef(false);
  const appStateRef = useRef(AppState.currentState);
  const lastWidgetRefreshAt = useRef(0);
  const pendingWidgetAction = useRef<null | { action: string | null; taskId: string | null }>(null);

  useEffect(() => {
    void registerBackgroundSync();
    initSyncListeners();
    const cleanupNotifications = initNotificationListeners(router);

    return () => {
      cleanupNotifications?.();
    };
  }, [router]);

  useEffect(() => {
    if (!__DEV__) return;
    void getLastWidgetHeadlessResult().then((result) => {
      if (result) {
        console.log('[widget-headless] last result', result);
      }
    });
  }, []);

  const refreshWidgetForLifecycle = useCallback(
    (source: string, force = false) => {
      if (!user?.id) return;
      const now = Date.now();
      if (!force && now - lastWidgetRefreshAt.current < 5000) {
        return;
      }
      lastWidgetRefreshAt.current = now;
      void refreshWidgetSnapshotForUser(user.id, { source }).catch((error) => {
        if (__DEV__) {
          console.warn('[widget-snapshot] lifecycle refresh skipped:', error?.message ?? error);
        }
      });
    },
    [user?.id],
  );

  useEffect(() => {
    if (!user?.id) return undefined;
    const subscription = AppState.addEventListener('change', (nextState) => {
      const previousState = appStateRef.current;
      appStateRef.current = nextState;
      if (nextState === 'active' && previousState !== 'active') {
        refreshWidgetForLifecycle('app_active', true);
      } else if (nextState !== 'active' && previousState === 'active') {
        refreshWidgetForLifecycle('app_background', true);
      }
    });
    return () => subscription.remove();
  }, [refreshWidgetForLifecycle, user?.id]);

  const handleWidgetAction = useCallback(
    async (parsed: { action: string | null; taskId: string | null }, source: string) => {
      if (__DEV__) {
        console.log('[widget-link]', {
          source,
          action: parsed.action,
          hasTaskId: Boolean(parsed.taskId),
          hasUser: Boolean(user?.id),
          isLoading,
          routerTarget:
            parsed.action === 'lock-in'
              ? '/flow-state'
              : parsed.action === 'complete'
                ? '/(app)'
                : '/(app)',
        });
      }

      if (parsed.action === 'lock-in') {
        router.replace({
          pathname: '/flow-state',
          params: parsed.taskId ? { taskId: parsed.taskId } : {},
        });
        return true;
      }

      if (parsed.action === 'complete' && parsed.taskId) {
        if (isLoading) {
          pendingWidgetAction.current = parsed;
          return true;
        }

        if (!user?.id) {
          router.replace('/(onboarding)');
          return true;
        }

        if (!claimWidgetAction(parsed.action, parsed.taskId)) {
          if (__DEV__) {
            console.log('[widget-link] duplicate completion ignored', {
              finalRouterTarget: '/(app)',
            });
          }
          router.replace('/(app)');
          return true;
        }

        try {
          if (__DEV__) {
            console.log('[widget-link] completion attempted', {
              hasTaskId: true,
              finalRouterTarget: '/(app)',
            });
          }
          await completeTask(parsed.taskId, user.id);
          await refreshWidgetSnapshotForUser(user.id, { source: 'widget_done_layout' });
          if (__DEV__) {
            console.log('[widget-link] completion success', {
              finalRouterTarget: '/(app)',
            });
          }
        } catch (error) {
          if (__DEV__) {
            console.warn('[widget-link] completion failed:', error instanceof Error ? error.message : error);
          }
        }
      }

      router.replace('/(app)');
      return true;
    },
    [isLoading, router, user?.id],
  );

  const handleIncomingUrl = useCallback(
    async (url: string | null, source: string) => {
      if (__DEV__) {
        const parsedWidget = parseWidgetDeepLink(url);
        console.log('[deep-link]', {
          source,
          hasUrl: Boolean(url),
          urlLength: url?.length ?? 0,
          parsedRoute: parsedWidget.route,
          isWidgetAction: parsedWidget.isWidgetAction,
          isFlowState: parsedWidget.isFlowState,
          hasTaskId: Boolean(parsedWidget.taskId),
        });
      }

      const quickCapture = parseQuickCaptureDeepLink(url);
      if (quickCapture.isQuickCapture) {
        const forcedRoute =
          quickCapture.force === 'quick_capture' || quickCapture.intakeRoute === 'quick_capture'
            ? 'quick_capture'
            : quickCapture.intakeRoute === 'brain_dump'
              ? 'brain_dump'
              : null;
        const classification = forcedRoute
          ? { route: forcedRoute, confidence: 1, score: forcedRoute === 'brain_dump' ? 99 : -99, reasons: ['explicit_route'] }
          : classifyExternalCapturePayload(quickCapture.payload);
        const targetRoute = classification.route;
        if (__DEV__) {
          console.log('[quick-capture-link]', {
            source,
            hasUrl: Boolean(url),
            route: quickCapture.route,
            path: quickCapture.path,
            hasText: Boolean(quickCapture.text),
            captureSource: quickCapture.source,
            classifierRoute: targetRoute,
            classifierScore: classification.score,
            classifierReasons: classification.reasons,
          });
        }

        if (quickCapture.text) {
          await setPendingExternalIntake(quickCapture.payload, classification).catch((error) => {
            if (__DEV__) {
              console.warn('[quick-capture-link] intake park skipped:', error?.message ?? error);
            }
          });
          if (targetRoute === 'quick_capture') {
            await setPendingQuickCapturePayload(quickCapture.payload, { source: quickCapture.source }).catch((error) => {
              if (__DEV__) {
                console.warn('[quick-capture-link] draft park skipped:', error?.message ?? error);
              }
            });
          }
        }

        if (targetRoute === 'brain_dump') {
          router.replace({
            pathname: '/brain-dump',
            params: quickCapture.text
              ? { text: quickCapture.text, source: quickCapture.source, external: '1' }
              : { source: quickCapture.source, external: '1' },
          });
        } else {
          router.replace({
            pathname: '/quick-capture',
            params: quickCapture.text
              ? { text: quickCapture.text, source: quickCapture.source }
              : { source: quickCapture.source },
          });
        }
        return true;
      }

      const widgetLink = parseWidgetDeepLink(url);
      if (widgetLink.isWidgetAction) {
        return handleWidgetAction(widgetLink, source);
      }

      if (widgetLink.isFlowState) {
        if (__DEV__) {
          console.log('[widget-link] routing direct flow-state', {
            hasTaskId: Boolean(widgetLink.taskId),
            routerTarget: '/flow-state',
          });
        }
        router.replace({
          pathname: '/flow-state',
          params: widgetLink.taskId ? { taskId: widgetLink.taskId } : {},
        });
        return true;
      }

      return false;
    },
    [handleWidgetAction, router],
  );

  const handleExternalCapturePayload = useCallback(
    async (payloadInput: Record<string, unknown> | null, source: string) => {
      const payload = normalizeQuickCapturePayload(payloadInput ?? {}, { source, maxLength: 2500 });
      if (__DEV__) {
        console.log('[external-capture] received', {
          source: payload.source,
          hasText: Boolean(payload.text),
          loggedIn: Boolean(user?.id),
          textLength: payload.text?.length ?? 0,
          lineCount: payload.text?.split(/\n+/).filter((line) => line.trim()).length ?? 0,
          hadUrl: Boolean(payload.url),
          hasFile: payload.hasFile,
          fileTextExtracted: payload.fileTextExtracted,
          fileExtension: payload.fileName ? String(payload.fileName).split('.').pop()?.toLowerCase() ?? null : null,
          mimeType: payload.mimeType,
          fileSize: payload.fileSize,
          truncated: payload.truncated,
        });
      }

      if (!payload.text && !payload.hasFile) {
        return false;
      }

      const classification = classifyExternalCapturePayload(payload);
      const savedIntake = await setPendingExternalIntake(payload, classification);
      if (__DEV__) {
        console.log('[external-capture] classifier result', {
          route: classification.route,
          score: classification.score,
          reasons: classification.reasons,
          source: payload.source,
        });
      }

      if (classification.route === 'brain_dump') {
        if (__DEV__) {
          console.log('[external-capture] route to brain-dump requested', {
            hasText: Boolean(savedIntake.payload.text),
            source: savedIntake.payload.source,
          });
        }
        router.replace({
          pathname: '/brain-dump',
          params: savedIntake.payload.text
            ? { text: savedIntake.payload.text, source: savedIntake.payload.source, external: '1' }
            : { source: savedIntake.payload.source, external: '1', unsupportedFile: savedIntake.payload.hasFile ? '1' : '0' },
        });
        return true;
      }

      const saved = await setPendingQuickCapturePayload(payload, { source: payload.source });
      if (__DEV__) {
        console.log('[external-capture] pending capture routed', {
          source: saved.source,
          duplicateIgnored: Boolean(saved.duplicateIgnored),
          loggedIn: Boolean(user?.id),
        });
        console.log('[external-capture] route to quick-capture requested', {
          hasText: Boolean(saved.text),
          source: saved.source,
        });
      }
      router.replace({
        pathname: '/quick-capture',
        params: { text: saved.text, source: saved.source },
      });
      return true;
    },
    [router, user?.id],
  );

  const consumeAndroidShareIntent = useCallback(
    async (source: string) => {
      if (Platform.OS !== 'android') {
        return false;
      }

      const module = NativeModules.DromeShareIntent;
      if (!module?.consumeShareIntent) {
        return false;
      }

      try {
        const payload = await module.consumeShareIntent();
        if (__DEV__) {
          console.log('[external-capture] android share intent checked', {
            source,
            received: Boolean(payload?.text || payload?.title || payload?.subject || payload?.url),
          });
        }
        if (!payload) {
          return false;
        }
        return handleExternalCapturePayload(payload, 'android_share');
      } catch (error) {
        if (__DEV__) {
          console.warn('[external-capture] android share consume skipped:', error instanceof Error ? error.message : error);
        }
        return false;
      }
    },
    [handleExternalCapturePayload],
  );

  useEffect(() => {
    let isMounted = true;

    if (!handledInitialUrl.current) {
      handledInitialUrl.current = true;
      void Linking.getInitialURL()
        .then((url) => {
          if (isMounted) {
            return handleIncomingUrl(url, 'initial').then((handled) => {
              if (__DEV__) {
                console.log('[external-capture] initial URL handled', {
                  handled,
                  skippedAndroidShareDuringInitialBoot: true,
                });
              }
              return handled;
            });
          }
          return false;
        })
        .catch((error) => {
          if (__DEV__) {
            console.warn('[deep-link] initial URL skipped:', error?.message ?? error);
          }
        });
    }

    const subscription = Linking.addEventListener('url', ({ url }) => {
      void handleIncomingUrl(url, 'event');
    });
    const shareSubscription = DeviceEventEmitter.addListener('DromeShareIntentReceived', (payload) => {
      void handleExternalCapturePayload(payload, 'android_share');
    });

    return () => {
      isMounted = false;
      subscription.remove();
      shareSubscription.remove();
    };
  }, [handleExternalCapturePayload, handleIncomingUrl]);

  useEffect(() => {
    if (isLoading) {
      return;
    }
    if (__DEV__) {
      console.log('[external-capture] auth_ready share consume attempted');
    }
    void consumeAndroidShareIntent('auth_ready');
  }, [consumeAndroidShareIntent, isLoading]);

  useEffect(() => {
    if (isLoading || !pendingWidgetAction.current) {
      return;
    }

    const pending = pendingWidgetAction.current;
    pendingWidgetAction.current = null;
    void handleWidgetAction(pending, 'pending');
  }, [handleWidgetAction, isLoading]);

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
