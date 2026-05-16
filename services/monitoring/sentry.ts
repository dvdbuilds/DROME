import * as Sentry from '@sentry/react-native';

import { env } from '@/utils/env';

let initialized = false;

export function initSentry(): void {
  if (initialized || !env.sentryDsn) {
    return;
  }

  Sentry.init({
    dsn: env.sentryDsn,
    enableInExpoDevelopment: false,
    tracesSampleRate: __DEV__ ? 0 : 0.2,
    debug: __DEV__,
  });

  initialized = true;
}

export { Sentry };
