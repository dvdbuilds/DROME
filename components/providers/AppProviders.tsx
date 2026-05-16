import { PostHogProvider } from 'posthog-react-native';
import { type PropsWithChildren } from 'react';
import { I18nextProvider } from 'react-i18next';

import i18n from '@/utils/i18n';
import { env } from '@/utils/env';

export function AppProviders({ children }: PropsWithChildren) {
  const content = <I18nextProvider i18n={i18n}>{children}</I18nextProvider>;

  if (!env.posthogApiKey) {
    return content;
  }

  return (
    <PostHogProvider apiKey={env.posthogApiKey} options={{ host: env.posthogHost }}>
      {content}
    </PostHogProvider>
  );
}
