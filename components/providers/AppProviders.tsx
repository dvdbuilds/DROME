import AsyncStorage from '@react-native-async-storage/async-storage';
import { PostHogProvider, usePostHog } from 'posthog-react-native';
import { Component, type ErrorInfo, type PropsWithChildren, type ReactNode, useEffect } from 'react';
import { I18nextProvider } from 'react-i18next';

import i18n from '@/utils/i18n';
import { env } from '@/utils/env';
import { setAnalyticsClient } from '@/utils/analytics';

const posthogStorage = {
  async getItem(key: string) {
    try {
      return await AsyncStorage.getItem(key);
    } catch (error) {
      if (__DEV__) {
        console.warn('[posthog] storage read failed:', error);
      }
      return null;
    }
  },
  async setItem(key: string, value: string) {
    try {
      await AsyncStorage.setItem(key, value);
    } catch (error) {
      if (__DEV__) {
        console.warn('[posthog] storage write failed:', error);
      }
    }
  },
};

class PostHogBoundary extends Component<
  PropsWithChildren<{ fallback: ReactNode }>,
  { hasPostHogError: boolean }
> {
  state = { hasPostHogError: false };

  static getDerivedStateFromError() {
    return { hasPostHogError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    if (__DEV__) {
      console.warn('[posthog] provider failed:', error, info.componentStack);
    }
  }

  render(): ReactNode {
    if (this.state.hasPostHogError) {
      return this.props.fallback;
    }

    return this.props.children;
  }
}

function AnalyticsClientBridge() {
  const posthog = usePostHog();

  useEffect(() => {
    setAnalyticsClient(posthog);

    return () => {
      setAnalyticsClient(null);
    };
  }, [posthog]);

  return null;
}

export function AppProviders({ children }: PropsWithChildren) {
  const content = <I18nextProvider i18n={i18n}>{children}</I18nextProvider>;

  if (!env.posthogApiKey) {
    return content;
  }

  return (
    <PostHogBoundary fallback={content}>
      <PostHogProvider
        apiKey={env.posthogApiKey}
        options={{
          host: env.posthogHost,
          persistence: 'file',
          customStorage: posthogStorage,
        }}>
        <AnalyticsClientBridge />
        {content}
      </PostHogProvider>
    </PostHogBoundary>
  );
}
