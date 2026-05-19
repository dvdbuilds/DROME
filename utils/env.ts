/**
 * Typed access to public environment variables (EXPO_PUBLIC_*).
 * Secrets must never be prefixed with EXPO_PUBLIC_.
 */
const read = (value: string | undefined): string | undefined => {
  return value && value.length > 0 ? value : undefined;
};

export const env = {
  supabaseUrl: read(process.env.EXPO_PUBLIC_SUPABASE_URL),
  supabaseAnonKey: read(process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY),
  sentryDsn: read(process.env.EXPO_PUBLIC_SENTRY_DSN),
  posthogApiKey:
    read(process.env.EXPO_PUBLIC_POSTHOG_KEY) ??
    read(process.env.EXPO_PUBLIC_POSTHOG_API_KEY),
  posthogHost: read(process.env.EXPO_PUBLIC_POSTHOG_HOST) ?? 'https://us.i.posthog.com',
} as const;

export const isSupabaseConfigured = Boolean(env.supabaseUrl && env.supabaseAnonKey);
