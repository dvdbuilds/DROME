import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL;
const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  console.warn(
    '[DROME] Supabase is not configured. Set EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_ANON_KEY in .env',
  );
}

/**
 * Shared Supabase client with AsyncStorage-backed auth session persistence.
 *
 * Production note: Expo/dev builds do not use certificate pinning by default.
 * For production native builds, DROME can consider a native pinning layer such
 * as react-native-ssl-pinning after reviewing operational tradeoffs. Do not add
 * pinning to Expo Go or client JS directly, and never embed private keys.
 */
export const supabase = createClient(supabaseUrl ?? '', supabaseAnonKey ?? '', {
  auth: {
    storage: AsyncStorage,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
  },
});
