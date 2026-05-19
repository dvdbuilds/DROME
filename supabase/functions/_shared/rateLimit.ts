type SupabaseLike = {
  from: (table: string) => any;
};

export const RATE_LIMITS = {
  free: 0,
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
  tierOverride?: SubscriptionTier,
) {
  const resetAt = nextResetIso();

  if (!userId || !requestType || !supabase) {
    console.log('[rateLimit] invalid input', {
      user_id_exists: Boolean(userId),
      request_type: requestType || null,
      supabase_exists: Boolean(supabase),
    });
    return {
      allowed: false,
      remaining: 0,
      resetAt,
      selectedLimit: 0,
      currentCountToday: 0,
      tier: 'free' as SubscriptionTier,
    };
  }

  try {
    let tier = tierOverride;

    if (!tier) {
      const { data: user, error: userError } = await supabase
        .from('users')
        .select('subscription')
        .eq('id', userId)
        .maybeSingle();

      if (userError) {
        console.log('[rateLimit] user tier lookup failed', {
          user_id_exists: Boolean(userId),
          request_type: requestType,
        });
        return {
          allowed: false,
          remaining: 0,
          resetAt,
          selectedLimit: 0,
          currentCountToday: 0,
          tier: 'free' as SubscriptionTier,
        };
      }

      tier = normalizeTier(user?.subscription);
    }

    const limit = limits[tier] ?? limits.free;

    const { count, error: countError } = await supabase
      .from('ai_call_log')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .eq('request_type', requestType)
      .gte('created_at', startOfTodayIso());

    if (countError) {
      console.log('[rateLimit] count failed', {
        user_id_exists: Boolean(userId),
        request_type: requestType,
        is_premium: tier === 'premium',
        selected_limit: limit,
      });
      return {
        allowed: false,
        remaining: 0,
        resetAt,
        selectedLimit: limit,
        currentCountToday: 0,
        tier,
      };
    }

    const used = count ?? 0;
    console.log('[rateLimit] evaluated', {
      user_id_exists: Boolean(userId),
      request_type: requestType,
      is_premium: tier === 'premium',
      selected_limit: limit,
      current_count_today: used,
      remaining: Math.max(limit - used, 0),
      allowed: used < limit,
    });

    if (used >= limit) {
      return {
        allowed: false,
        remaining: 0,
        resetAt,
        selectedLimit: limit,
        currentCountToday: used,
        tier,
      };
    }

    // Insert only after all validation has passed and the caller is about to
    // make the AI provider call.
    const { error: insertError } = await supabase.from('ai_call_log').insert({
      user_id: userId,
      request_type: requestType,
    });

    if (insertError) {
      console.log('[rateLimit] insert failed', {
        user_id_exists: Boolean(userId),
        request_type: requestType,
        is_premium: tier === 'premium',
        selected_limit: limit,
        current_count_today: used,
      });
      return {
        allowed: false,
        remaining: Math.max(limit - used, 0),
        resetAt,
        selectedLimit: limit,
        currentCountToday: used,
        tier,
      };
    }

    return {
      allowed: true,
      remaining: Math.max(limit - used - 1, 0),
      resetAt,
      selectedLimit: limit,
      currentCountToday: used,
      tier,
    };
  } catch (error) {
    console.log('[rateLimit] exception', error instanceof Error ? error.message : 'unknown');
    return {
      allowed: false,
      remaining: 0,
      resetAt,
      selectedLimit: 0,
      currentCountToday: 0,
      tier: 'free' as SubscriptionTier,
    };
  }
}
