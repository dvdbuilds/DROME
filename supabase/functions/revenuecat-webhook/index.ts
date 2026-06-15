import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const CORS_HEADERS = {
  'content-type': 'application/json',
};

const ACTIVE_EVENT_TYPES = new Set([
  'INITIAL_PURCHASE',
  'RENEWAL',
  'PRODUCT_CHANGE',
  'UNCANCELLATION',
  'NON_RENEWING_PURCHASE',
]);

const INACTIVE_EVENT_TYPES = new Set([
  'EXPIRATION',
  'REFUND',
  'PRODUCT_NOT_AVAILABLE',
  'SUBSCRIPTION_PAUSED',
  'TRANSFER',
]);
const HARD_INACTIVE_EVENT_TYPES = new Set([
  'EXPIRATION',
  'REFUND',
  'PRODUCT_NOT_AVAILABLE',
  'SUBSCRIPTION_PAUSED',
  'TRANSFER',
]);

const CAUTION_EVENT_TYPES = new Set(['CANCELLATION', 'BILLING_ISSUE']);

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: CORS_HEADERS,
  });
}

function readAuthSecret(req: Request) {
  const header = req.headers.get('Authorization') ?? req.headers.get('authorization') ?? '';
  const bearerMatch = header.match(/^Bearer\s+(.+)$/i);
  return bearerMatch?.[1]?.trim() ?? header.trim();
}

function safeString(value: unknown, maxLength = 240) {
  if (value == null) return null;
  const text = String(value).trim();
  return text ? text.slice(0, maxLength) : null;
}

function isUuid(value: unknown) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    String(value ?? ''),
  );
}

function msToIso(value: unknown) {
  const ms = Number(value);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const date = new Date(ms);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function isFuture(iso: string | null) {
  if (!iso) return true;
  const time = new Date(iso).getTime();
  return Number.isFinite(time) && time > Date.now();
}

function normalizeEntitlementIds(event: Record<string, unknown>) {
  const ids = new Set<string>();
  const entitlementId = safeString(event.entitlement_id ?? event.entitlement_identifier);
  if (entitlementId) ids.add(entitlementId);

  const entitlementIds = event.entitlement_ids ?? event.entitlement_identifiers;
  if (Array.isArray(entitlementIds)) {
    entitlementIds.forEach((item) => {
      const id = safeString(item);
      if (id) ids.add(id);
    });
  }

  if (typeof entitlementIds === 'string') {
    entitlementIds.split(',').forEach((item) => {
      const id = safeString(item);
      if (id) ids.add(id);
    });
  }

  return [...ids];
}

function getPremiumProductIds() {
  return new Set(
    String(Deno.env.get('REVENUECAT_PREMIUM_PRODUCT_IDS') ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
  );
}

function eventMatchesPremium(
  event: Record<string, unknown>,
  premiumEntitlementId: string,
  premiumProductIds: Set<string>,
) {
  const entitlementIds = normalizeEntitlementIds(event);
  if (entitlementIds.length > 0) {
    return entitlementIds.includes(premiumEntitlementId);
  }

  const productId = safeString(event.product_id, 240);
  return Boolean(productId && premiumProductIds.has(productId));
}

function firstPremiumEntitlement(event: Record<string, unknown>, premiumEntitlementId: string) {
  const entitlementIds = normalizeEntitlementIds(event);
  return entitlementIds.includes(premiumEntitlementId) ? premiumEntitlementId : entitlementIds[0] ?? premiumEntitlementId;
}

function safeEventPayload(event: Record<string, unknown>) {
  return {
    id: safeString(event.id ?? event.event_id),
    type: safeString(event.type),
    app_user_id: safeString(event.app_user_id),
    original_app_user_id: safeString(event.original_app_user_id),
    product_id: safeString(event.product_id),
    entitlement_id: safeString(event.entitlement_id ?? event.entitlement_identifier),
    entitlement_ids: normalizeEntitlementIds(event).slice(0, 12),
    store: safeString(event.store),
    environment: safeString(event.environment),
    purchased_at_ms: Number(event.purchased_at_ms) || null,
    expiration_at_ms: Number(event.expiration_at_ms) || null,
    cancelled_at_ms: Number(event.cancelled_at_ms) || null,
    billing_issues_detected_at_ms: Number(event.billing_issues_detected_at_ms) || null,
  };
}

function deriveEntitlementState(
  event: Record<string, unknown>,
  premiumEntitlementId: string,
  premiumProductIds: Set<string>,
) {
  const type = safeString(event.type, 80) ?? 'UNKNOWN';
  const expirationAt = msToIso(event.expiration_at_ms);
  const premiumMatch = eventMatchesPremium(event, premiumEntitlementId, premiumProductIds);
  const entitlementId = firstPremiumEntitlement(event, premiumEntitlementId);

  if (type === 'TEST') {
    return { shouldUpdateEntitlement: false, entitlementId, isPremium: false, status: 'test_received' };
  }

  if (!premiumMatch) {
    return { shouldUpdateEntitlement: false, entitlementId, isPremium: false, status: 'non_premium_entitlement' };
  }

  if (ACTIVE_EVENT_TYPES.has(type)) {
    const active = isFuture(expirationAt);
    return { shouldUpdateEntitlement: true, entitlementId, isPremium: active, status: active ? 'active' : 'expired' };
  }

  if (type === 'CANCELLATION') {
    const active = isFuture(expirationAt);
    return { shouldUpdateEntitlement: true, entitlementId, isPremium: active, status: active ? 'cancelled' : 'expired' };
  }

  if (type === 'BILLING_ISSUE') {
    const active = isFuture(expirationAt);
    return {
      shouldUpdateEntitlement: true,
      entitlementId,
      isPremium: active,
      status: active ? 'billing_issue' : 'expired',
    };
  }

  if (INACTIVE_EVENT_TYPES.has(type)) {
    return { shouldUpdateEntitlement: true, entitlementId, isPremium: false, status: type.toLowerCase() };
  }

  if (CAUTION_EVENT_TYPES.has(type)) {
    const active = isFuture(expirationAt);
    return { shouldUpdateEntitlement: true, entitlementId, isPremium: active, status: type.toLowerCase() };
  }

  return { shouldUpdateEntitlement: false, entitlementId, isPremium: false, status: 'unknown_event' };
}

async function userExists(supabase: ReturnType<typeof createClient>, userId: string) {
  const { data, error } = await supabase.from('users').select('id').eq('id', userId).maybeSingle();
  if (error) return false;
  return Boolean(data?.id);
}

async function resolveUserId(supabase: ReturnType<typeof createClient>, event: Record<string, unknown>) {
  const candidates = [
    safeString(event.app_user_id),
    safeString(event.original_app_user_id),
    ...(Array.isArray(event.aliases) ? event.aliases.map((item) => safeString(item)) : []),
  ].filter((item): item is string => Boolean(item));

  for (const candidate of candidates) {
    if (isUuid(candidate) && await userExists(supabase, candidate)) {
      return candidate;
    }
  }

  return null;
}

async function updateWebhookEvent(
  supabase: ReturnType<typeof createClient>,
  webhookEventId: string | null,
  patch: Record<string, unknown>,
) {
  if (!webhookEventId) return;
  await supabase
    .from('webhook_events')
    .update({ ...patch, processed_at: new Date().toISOString() })
    .eq('id', webhookEventId);
}

async function syncUsersSubscriptionSnapshot(
  supabase: ReturnType<typeof createClient>,
  userId: string,
  isPremium: boolean,
  expirationAt: string | null,
  eventType: string,
) {
  if (isPremium) {
    return supabase
      .from('users')
      .update({
        subscription: 'premium',
        subscription_expires_at: expirationAt,
      })
      .eq('id', userId);
  }

  const { data } = await supabase
    .from('users')
    .select('subscription, subscription_expires_at')
    .eq('id', userId)
    .maybeSingle();
  const currentExpiresAt = data?.subscription_expires_at ? new Date(String(data.subscription_expires_at)).getTime() : null;
  // Hard inactive RevenueCat events must clear the legacy users.subscription
  // snapshot too; otherwise older fallback checks can keep expired RC users premium.
  const hardInactiveRevenueCatEvent = HARD_INACTIVE_EVENT_TYPES.has(eventType);
  const shouldDowngradeSnapshot =
    hardInactiveRevenueCatEvent ||
    (
      currentExpiresAt == null ||
      (Number.isFinite(currentExpiresAt) && currentExpiresAt <= Date.now())
    );

  if (!shouldDowngradeSnapshot) {
    return { error: null };
  }

  return supabase
    .from('users')
    .update({
      subscription: 'free',
      subscription_expires_at: expirationAt,
    })
    .eq('id', userId);
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') {
    return jsonResponse({ ok: false, error_type: 'method_not_allowed' }, 405);
  }

  const expectedSecret = Deno.env.get('REVENUECAT_WEBHOOK_SECRET');
  const receivedSecret = readAuthSecret(req);
  if (!expectedSecret || receivedSecret !== expectedSecret) {
    console.warn('[revenuecat-webhook] rejected request', {
      hasExpectedSecret: Boolean(expectedSecret),
      hasReceivedSecret: Boolean(receivedSecret),
    });
    return jsonResponse({ ok: false, error_type: 'unauthorized' }, 401);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceRoleKey) {
    console.error('[revenuecat-webhook] missing Supabase service configuration');
    return jsonResponse({ ok: false, error_type: 'server_config' }, 500);
  }

  const body = await req.json().catch(() => null);
  const event = body?.event && typeof body.event === 'object' ? body.event as Record<string, unknown> : null;
  if (!event) {
    return jsonResponse({ ok: false, error_type: 'invalid_payload' }, 400);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const premiumEntitlementId = Deno.env.get('REVENUECAT_PREMIUM_ENTITLEMENT_ID') ?? 'premium';
  const premiumProductIds = getPremiumProductIds();
  const eventId = safeString(event.id ?? event.event_id, 160);
  const eventType = safeString(event.type, 80) ?? 'UNKNOWN';
  const appUserId = safeString(event.app_user_id, 240);
  const safePayload = safeEventPayload(event);

  let webhookEventId: string | null = null;
  const { data: insertedEvent, error: eventInsertError } = await supabase
    .from('webhook_events')
    .insert({
      provider: 'revenuecat',
      event_id: eventId,
      event_type: eventType,
      app_user_id: appUserId,
      payload: safePayload,
      status: 'received',
    })
    .select('id')
    .maybeSingle();

  if (eventInsertError) {
    if (eventInsertError.code === '23505' && eventId) {
      console.log('[revenuecat-webhook] duplicate event ignored', { eventType, hasEventId: true });
      return jsonResponse({ ok: true, duplicate: true });
    }
    console.error('[revenuecat-webhook] event audit insert failed', {
      eventType,
      code: eventInsertError.code,
      message: eventInsertError.message,
    });
    return jsonResponse({ ok: false, error_type: 'audit_insert_failed' }, 500);
  }
  webhookEventId = insertedEvent?.id ?? null;

  const state = deriveEntitlementState(event, premiumEntitlementId, premiumProductIds);
  const userId = await resolveUserId(supabase, event);

  console.log('[revenuecat-webhook] event received', {
    eventType,
    mappedUser: Boolean(userId),
    entitlementId: state.entitlementId,
    isPremium: state.isPremium,
    status: state.status,
  });

  if (eventType === 'TEST') {
    await updateWebhookEvent(supabase, webhookEventId, { status: 'test_received' });
    return jsonResponse({ ok: true, status: 'test_received' });
  }

  if (!userId) {
    await updateWebhookEvent(supabase, webhookEventId, {
      status: 'unlinked',
      error: 'no_reliable_user_mapping',
    });
    return jsonResponse({ ok: true, status: 'unlinked' });
  }

  if (!state.shouldUpdateEntitlement) {
    await updateWebhookEvent(supabase, webhookEventId, { status: state.status });
    return jsonResponse({ ok: true, status: state.status });
  }

  const expirationAt = msToIso(event.expiration_at_ms);
  const entitlementPayload = {
    user_id: userId,
    revenuecat_app_user_id: appUserId ?? userId,
    original_app_user_id: safeString(event.original_app_user_id),
    entitlement_id: state.entitlementId,
    is_premium: state.isPremium,
    status: state.status,
    product_id: safeString(event.product_id),
    store: safeString(event.store),
    environment: safeString(event.environment),
    purchased_at: msToIso(event.purchased_at_ms),
    expiration_at: expirationAt,
    cancelled_at: msToIso(event.cancelled_at_ms),
    billing_issue_at: msToIso(event.billing_issues_detected_at_ms),
    last_event_type: eventType,
    last_event_id: eventId,
    raw_event: safePayload,
    updated_at: new Date().toISOString(),
  };

  const { error: entitlementError } = await supabase
    .from('user_entitlements')
    .upsert(entitlementPayload, {
      onConflict: 'user_id,entitlement_id',
    });

  if (entitlementError) {
    console.error('[revenuecat-webhook] entitlement upsert failed', {
      eventType,
      code: entitlementError.code,
      message: entitlementError.message,
    });
    await updateWebhookEvent(supabase, webhookEventId, {
      status: 'failed',
      error: 'entitlement_upsert_failed',
    });
    return jsonResponse({ ok: false, error_type: 'entitlement_upsert_failed' }, 500);
  }

  const { error: userUpdateError } = await syncUsersSubscriptionSnapshot(
    supabase,
    userId,
    state.isPremium,
    expirationAt,
    eventType,
  );

  if (userUpdateError) {
    console.error('[revenuecat-webhook] user subscription update failed', {
      eventType,
      code: userUpdateError.code,
      message: userUpdateError.message,
    });
    await updateWebhookEvent(supabase, webhookEventId, {
      status: 'failed',
      error: 'user_update_failed',
    });
    return jsonResponse({ ok: false, error_type: 'user_update_failed' }, 500);
  }

  await updateWebhookEvent(supabase, webhookEventId, { status: 'processed' });
  return jsonResponse({
    ok: true,
    status: 'processed',
    event_type: eventType,
    mapped_user: true,
    entitlement_id: state.entitlementId,
    is_premium: state.isPremium,
  });
});
