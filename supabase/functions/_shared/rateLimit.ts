type SupabaseLike = {
  from: (table: string) => any;
};

export const RATE_LIMITS = {
  free: 3,
  premium: 100,
} as const;

type SubscriptionTier = keyof typeof RATE_LIMITS;

function startOfTodayIso() {
  const now = new Date();
  now.setUTCHours(0, 0, 0, 0);
  return now.toISOString();
}

function nextResetIso() {
  const reset = new Date();
  reset.setUTCDate(reset.getUTCDate() + 1);
  reset.setUTCHours(0, 0, 0, 0);
  return reset.toISOString();
}

function normalizeTier(subscription?: string | null): SubscriptionTier {
  return subscription === 'premium' ? 'premium' : 'free';
}

export async function checkRateLimit(
  userId: string,
  requestType: string,
  supabase: SupabaseLike,
  limits: typeof RATE_LIMITS = RATE_LIMITS,
) {
  const resetAt = nextResetIso();

  if (!userId || !requestType || !supabase) {
    return { allowed: false, remaining: 0, resetAt };
  }

  try {
    const { data: user, error: userError } = await supabase
      .from('users')
      .select('subscription')
      .eq('id', userId)
      .maybeSingle();

    if (userError) {
      return { allowed: false, remaining: 0, resetAt };
    }

    const tier = normalizeTier(user?.subscription);
    const limit = limits[tier] ?? limits.free;

    const { count, error: countError } = await supabase
      .from('ai_call_log')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .eq('request_type', requestType)
      .gte('created_at', startOfTodayIso());

    if (countError) {
      return { allowed: false, remaining: 0, resetAt };
    }

    const used = count ?? 0;
    if (used >= limit) {
      return { allowed: false, remaining: 0, resetAt };
    }

    const { error: insertError } = await supabase.from('ai_call_log').insert({
      user_id: userId,
      request_type: requestType,
    });

    if (insertError) {
      return { allowed: false, remaining: Math.max(limit - used, 0), resetAt };
    }

    return {
      allowed: true,
      remaining: Math.max(limit - used - 1, 0),
      resetAt,
    };
  } catch {
    return { allowed: false, remaining: 0, resetAt };
  }
}
