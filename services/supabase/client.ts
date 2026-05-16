import type { SupabaseClient } from '@supabase/supabase-js';

import { supabase } from '@/utils/supabase';
import { isSupabaseConfigured } from '@/utils/env';

export function getSupabase(): SupabaseClient | null {
  return isSupabaseConfigured ? supabase : null;
}

export { supabase };
