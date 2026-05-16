/**
 * Typed access to public environment variables (EXPO_PUBLIC_*).
 * Secrets must never be prefixed with EXPO_PUBLIC_.
 */
const read = (key: string): string | undefined => {
  const value = process.env[key];
  return value && value.length > 0 ? value : undefined;
};

export const env = {
  supabaseUrl: read('EXPO_PUBLIC_SUPABASE_URL'),
  supabaseAnonKey: read('EXPO_PUBLIC_SUPABASE_ANON_KEY'),
  sentryDsn: read('EXPO_PUBLIC_SENTRY_DSN'),
  posthogApiKey: read('EXPO_PUBLIC_POSTHOG_API_KEY'),
  posthogHost: read('EXPO_PUBLIC_POSTHOG_HOST') ?? 'https://us.i.posthog.com',
} as const;

export const isSupabaseConfigured = Boolean(env.supabaseUrl && env.supabaseAnonKey);
