import * as Sentry from '@sentry/react-native';

import { env } from '@/utils/env';

let initialized = false;

const PRIVATE_KEY_PATTERNS = [
  /email/i,
  /invite/i,
  /code/i,
  /title/i,
  /text/i,
  /commitment/i,
  /transcript/i,
  /latitude/i,
  /longitude/i,
  /coordinate/i,
  /location/i,
];

function scrubValue(key: string, value: unknown): unknown {
  if (PRIVATE_KEY_PATTERNS.some((pattern) => pattern.test(key))) {
    return '[Filtered]';
  }

  if (Array.isArray(value)) {
    return value.map((item, index) => scrubValue(String(index), item));
  }

  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([childKey, childValue]) => [
        childKey,
        scrubValue(childKey, childValue),
      ]),
    );
  }

  return value;
}

function scrubEvent(event: any): any {
  const nextEvent = { ...event };
  if (nextEvent.request) {
    nextEvent.request = {
      ...nextEvent.request,
      cookies: undefined,
      data: undefined,
      headers: undefined,
      query_string: undefined,
    };
  }

  if (nextEvent.contexts) {
    nextEvent.contexts = scrubValue('contexts', nextEvent.contexts);
  }

  if (nextEvent.extra) {
    nextEvent.extra = scrubValue('extra', nextEvent.extra);
  }

  if (Array.isArray(nextEvent.breadcrumbs)) {
    nextEvent.breadcrumbs = nextEvent.breadcrumbs.map((breadcrumb: { data?: Record<string, unknown>; [key: string]: unknown }) => ({
      ...breadcrumb,
      data: breadcrumb.data ? scrubValue('data', breadcrumb.data) as Record<string, unknown> : undefined,
    }));
  }

  return nextEvent;
}

export function initSentry(): void {
  if (initialized) {
    return;
  }

  if (env.sentryDsn) {
    Sentry.init({
      dsn: env.sentryDsn,
      environment: __DEV__ ? 'development' : 'production',
      tracesSampleRate: 0.1,
      debug: false,
      beforeSend: scrubEvent,
    });
  } else if (__DEV__) {
    console.warn('[sentry] EXPO_PUBLIC_SENTRY_DSN is missing; crash reporting disabled.');
  }

  initialized = true;
}

export function setSentryUserContext(user: { id?: string } | null, plan?: string | null): void {
  if (!env.sentryDsn) {
    return;
  }

  if (user?.id) {
    Sentry.setUser({ id: user.id });
    if (plan) {
      Sentry.setTag('subscription_plan', plan);
    }
    return;
  }

  Sentry.setUser(null);
  Sentry.setTag('subscription_plan', 'unknown');
}

export function captureSafeException(error: unknown, context: Record<string, unknown> = {}): void {
  if (!env.sentryDsn) {
    return;
  }

  Sentry.captureException(error, {
    extra: scrubValue('context', context) as Record<string, unknown>,
  });
}

export function addSafeBreadcrumb(message: string, data: Record<string, unknown> = {}): void {
  if (!env.sentryDsn) {
    return;
  }

  Sentry.addBreadcrumb({
    category: 'drome',
    level: 'info',
    message,
    data: scrubValue('data', data) as Record<string, unknown>,
  });
}

export { Sentry };
