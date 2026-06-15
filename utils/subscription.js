import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import { Platform } from 'react-native';

import { supabase } from './supabase';

const PREMIUM_ENTITLEMENT = 'premium';
const PREMIUM_CACHE_KEY = 'drome_premium_status';
const PREMIUM_CACHE_TTL_MS = 5 * 60 * 1000;
const REVENUECAT_KEY = process.env.EXPO_PUBLIC_REVENUECAT_KEY;
const PREMIUM_SOURCE = {
  revenuecat: 'revenuecat',
  supabaseAdminGrant: 'supabase_admin_grant',
  none: 'none',
};

let PurchasesModule = null;
let isConfigured = false;
let configuredUserId = null;
let loggedTrustedSyncNotice = false;

function isExpoGo() {
  return Constants.executionEnvironment === ExecutionEnvironment.StoreClient;
}

function canUseRevenueCat() {
  return Boolean(REVENUECAT_KEY) && Platform.OS !== 'web' && !isExpoGo();
}

async function getPurchases() {
  if (!canUseRevenueCat()) {
    return null;
  }

  if (!PurchasesModule) {
    const module = await import('react-native-purchases');
    PurchasesModule = module.default ?? module.Purchases ?? module;
  }

  return PurchasesModule;
}

function hasPremiumEntitlement(customerInfo) {
  return Boolean(customerInfo?.entitlements?.active?.[PREMIUM_ENTITLEMENT]);
}

function getPremiumCacheKey(userId) {
  return userId ? `${PREMIUM_CACHE_KEY}_${userId}` : PREMIUM_CACHE_KEY;
}

async function readPremiumCache(userId) {
  try {
    const raw = await AsyncStorage.getItem(getPremiumCacheKey(userId));
    if (!raw) {
      return null;
    }

    const cached = JSON.parse(raw);
    if (!cached?.expiresAt || Date.now() > cached.expiresAt) {
      return null;
    }

    if (typeof cached === 'boolean') {
      return { isPremium: cached, premiumSource: cached ? PREMIUM_SOURCE.revenuecat : PREMIUM_SOURCE.none };
    }

    return {
      isPremium: Boolean(cached.isPremium),
      premiumSource: cached.premiumSource ?? PREMIUM_SOURCE.none,
    };
  } catch {
    return null;
  }
}

async function writePremiumCache(nextIsPremium, premiumSource = PREMIUM_SOURCE.none, userId = null) {
  await AsyncStorage.setItem(
    getPremiumCacheKey(userId),
    JSON.stringify({
      isPremium: Boolean(nextIsPremium),
      premiumSource,
      cachedAt: Date.now(),
      expiresAt: Date.now() + PREMIUM_CACHE_TTL_MS,
    }),
  );
}

async function syncSubscriptionToSupabase(userId, nextIsPremium) {
  if (!userId) {
    return;
  }

  if (__DEV__ && !loggedTrustedSyncNotice) {
    loggedTrustedSyncNotice = true;
    console.log('[premium] subscription server sync skipped on client', {
      hasUserId: Boolean(userId),
      nextIsPremium: Boolean(nextIsPremium),
      reason: 'trusted_server_sync_required',
    });
  }
  return { ok: false, reason: 'trusted_server_sync_required' };
}

function friendlyPurchaseError(error) {
  if (error?.userCancelled || error?.code === 'PURCHASE_CANCELLED') {
    return null;
  }

  return 'Purchase is unavailable right now. Please try again in a moment.';
}

function findPackage(offerings, packageType) {
  const current = offerings?.current;
  if (!current) {
    return null;
  }

  if (packageType === 'monthly') {
    return (
      current.monthly ??
      current.availablePackages?.find((item) => item.packageType === 'MONTHLY') ??
      null
    );
  }

  if (packageType === 'annual') {
    return (
      current.annual ??
      current.availablePackages?.find((item) => item.packageType === 'ANNUAL') ??
      null
    );
  }

  return null;
}

function getPackageSnapshot(pkg) {
  if (!pkg) {
    return null;
  }

  return {
    identifier: pkg.identifier,
    packageType: pkg.packageType,
    productIdentifier: pkg.product?.identifier,
    title: pkg.product?.title,
    priceString: pkg.product?.priceString,
    pricePerMonthString: pkg.product?.pricePerMonthString,
    introPrice: pkg.product?.introPrice ?? null,
    rawPackage: pkg,
  };
}

function isFutureOrEmpty(timestamp) {
  if (!timestamp) {
    return true;
  }

  const expiresAt = new Date(timestamp).getTime();
  return Number.isFinite(expiresAt) && expiresAt > Date.now();
}

async function getSupabaseAdminPremiumStatus(userId) {
  if (!userId) {
    return { isPremium: false, premiumSource: PREMIUM_SOURCE.none, profile: null };
  }

  try {
    const { data: entitlementData, error: entitlementError } = await supabase
      .from('user_entitlements')
      .select('is_premium, expiration_at, status')
      .eq('user_id', userId)
      .eq('entitlement_id', PREMIUM_ENTITLEMENT)
      .eq('is_premium', true)
      .maybeSingle();

    if (!entitlementError && entitlementData?.is_premium === true) {
      const entitlementExpiresAt = entitlementData?.expiration_at
        ? new Date(entitlementData.expiration_at).getTime()
        : null;
      const entitlementActive =
        entitlementExpiresAt == null || (Number.isFinite(entitlementExpiresAt) && entitlementExpiresAt > Date.now());
      if (entitlementActive) {
        return {
          isPremium: true,
          premiumSource: PREMIUM_SOURCE.revenuecat,
          profile: null,
        };
      }
    }

    // users.subscription must be admin-controlled. Client RLS should prevent
    // normal users from updating subscription/subscription_expires_at directly.
    const { data, error } = await supabase
      .from('users')
      .select('subscription, subscription_expires_at')
      .eq('id', userId)
      .maybeSingle();

    if (error) {
      throw error;
    }

    const hasAdminGrant =
      data?.subscription === 'premium' && isFutureOrEmpty(data?.subscription_expires_at);

    return {
      isPremium: Boolean(hasAdminGrant),
      premiumSource: hasAdminGrant ? PREMIUM_SOURCE.supabaseAdminGrant : PREMIUM_SOURCE.none,
      profile: data ?? null,
    };
  } catch (error) {
    if (__DEV__) {
      console.warn('[premium] Supabase admin grant check failed:', error?.message ?? error);
    }
    return { isPremium: false, premiumSource: PREMIUM_SOURCE.none, profile: null };
  }
}

async function resolveSupabaseFallback(userId) {
  const fallback = await getSupabaseAdminPremiumStatus(userId);
  if (__DEV__) {
    if (__DEV__) console.log('[premium] source:', fallback.premiumSource);
  }
  await writePremiumCache(fallback.isPremium, fallback.premiumSource, userId);
  return fallback;
}

async function syncRevenueCatStatusToSupabase(userId, revenueCatIsPremium) {
  if (!userId) {
    return;
  }

  if (!revenueCatIsPremium) {
    const fallback = await getSupabaseAdminPremiumStatus(userId);
    if (fallback.isPremium) {
      return;
    }
  }

  await syncSubscriptionToSupabase(userId, revenueCatIsPremium);
}

export async function initRevenueCat(userId) {
  if (!REVENUECAT_KEY) {
    if (__DEV__) {
      console.warn('[revenuecat] EXPO_PUBLIC_REVENUECAT_KEY is missing.');
    }
    return { ok: false, message: 'RevenueCat key is missing.' };
  }

  if (!canUseRevenueCat()) {
    if (__DEV__) {
      console.warn('[revenuecat] skipped in this Expo environment.');
    }
    return { ok: false, message: 'RevenueCat is unavailable in this environment.' };
  }

  try {
    const Purchases = await getPurchases();
    if (!Purchases) {
      return { ok: false, message: 'RevenueCat is unavailable.' };
    }

    if (!isConfigured) {
      if (__DEV__) {
        await Purchases.setLogLevel?.(Purchases.LOG_LEVEL?.DEBUG ?? 'DEBUG');
      }
      Purchases.configure({
        apiKey: REVENUECAT_KEY,
        appUserID: userId ?? undefined,
      });
      isConfigured = true;
      configuredUserId = userId ?? null;
    } else if (userId && configuredUserId !== userId) {
      await Purchases.logIn(userId);
      configuredUserId = userId;
    }

    if (__DEV__) {
      void logRevenueCatDebugStatus(userId ? { id: userId } : null);
    }

    return { ok: true };
  } catch (error) {
    if (__DEV__) {
      console.warn('[revenuecat] init failed:', error?.message ?? error);
    }
    return { ok: false, message: 'RevenueCat could not initialize.' };
  }
}

export async function getPremiumStatus(userId = null) {
  const cached = await readPremiumCache(userId);
  if (cached !== null) {
    if (__DEV__) {
      if (__DEV__) console.log('[premium] source:', cached.premiumSource);
    }
    return cached;
  }

  try {
    const Purchases = await getPurchases();
    if (!Purchases) {
      return resolveSupabaseFallback(userId);
    }

    if (!isConfigured) {
      const initResult = await initRevenueCat(userId);
      if (!initResult.ok) {
        return resolveSupabaseFallback(userId);
      }
    } else if (userId && configuredUserId !== userId) {
      await Purchases.logIn(userId);
      configuredUserId = userId;
    }

    const customerInfo = await Purchases.getCustomerInfo();
    if (hasPremiumEntitlement(customerInfo)) {
      await writePremiumCache(true, PREMIUM_SOURCE.revenuecat, userId);
      await syncRevenueCatStatusToSupabase(userId, true).catch((error) => {
        if (__DEV__) {
          console.warn('[revenuecat] subscription sync failed:', error?.message ?? error);
        }
      });
      if (__DEV__) {
        if (__DEV__) console.log('[premium] source:', PREMIUM_SOURCE.revenuecat);
      }
      return { isPremium: true, premiumSource: PREMIUM_SOURCE.revenuecat, customerInfo };
    }

    return resolveSupabaseFallback(userId);
  } catch (error) {
    if (__DEV__) {
      console.warn('[revenuecat] premium check failed:', error?.message ?? error);
    }
    return resolveSupabaseFallback(userId);
  }
}

export async function isPremium(userId = null) {
  const status = await getPremiumStatus(userId);
  return Boolean(status.isPremium);
}

export async function refreshPremiumStatus(userId) {
  try {
    const Purchases = await getPurchases();
    if (!Purchases) {
      const fallback = await resolveSupabaseFallback(userId);
      return { ok: true, ...fallback };
    }

    if (!isConfigured) {
      const initResult = await initRevenueCat(userId);
      if (!initResult.ok) {
        const fallback = await resolveSupabaseFallback(userId);
        return { ok: true, ...fallback };
      }
    } else if (userId && configuredUserId !== userId) {
      await Purchases.logIn(userId);
      configuredUserId = userId;
    }

    const customerInfo = await Purchases.getCustomerInfo();
    const revenueCatIsPremium = hasPremiumEntitlement(customerInfo);

    if (revenueCatIsPremium) {
      await writePremiumCache(true, PREMIUM_SOURCE.revenuecat, userId);
      await syncRevenueCatStatusToSupabase(userId, true).catch((error) => {
        if (__DEV__) {
          console.warn('[revenuecat] subscription sync failed:', error?.message ?? error);
        }
      });
      if (__DEV__) {
        if (__DEV__) console.log('[premium] source:', PREMIUM_SOURCE.revenuecat);
      }
      return {
        ok: true,
        isPremium: true,
        premiumSource: PREMIUM_SOURCE.revenuecat,
        customerInfo,
      };
    }

    const fallback = await resolveSupabaseFallback(userId);
    if (!fallback.isPremium) {
      await syncRevenueCatStatusToSupabase(userId, false).catch((error) => {
        if (__DEV__) {
          console.warn('[revenuecat] subscription sync failed:', error?.message ?? error);
        }
      });
    }

    return { ok: true, ...fallback, customerInfo };
  } catch (error) {
    if (__DEV__) {
      console.warn('[revenuecat] refresh failed:', error?.message ?? error);
    }
    const fallback = await resolveSupabaseFallback(userId);
    return { ok: true, ...fallback, message: fallback.isPremium ? undefined : 'Could not refresh subscription.' };
  }
}

export async function getOfferings() {
  try {
    const Purchases = await getPurchases();
    if (!Purchases) {
      return {
        ok: false,
        monthly: null,
        annual: null,
        packages: [],
        message: 'Subscriptions are not available in this build yet.',
      };
    }

    if (!isConfigured) {
      const initResult = await initRevenueCat();
      if (!initResult.ok) {
        return { ok: false, monthly: null, annual: null, packages: [], message: initResult.message };
      }
    }

    const offerings = await Purchases.getOfferings();
    const monthly = getPackageSnapshot(findPackage(offerings, 'monthly'));
    const annual = getPackageSnapshot(findPackage(offerings, 'annual'));
    const packages = offerings.current?.availablePackages?.map(getPackageSnapshot).filter(Boolean) ?? [];

    if (__DEV__) {
      if (__DEV__) console.log('[revenuecat] offerings/packages:', packages);
    }

    return { ok: true, offerings, monthly, annual, packages };
  } catch (error) {
    if (__DEV__) {
      console.warn('[revenuecat] offerings failed:', error?.message ?? error);
    }
    return {
      ok: false,
      monthly: null,
      annual: null,
      packages: [],
      message: 'Subscription options are still loading. Please try again soon.',
    };
  }
}

export async function subscribe(packageType, userId) {
  try {
    const Purchases = await getPurchases();
    if (!Purchases) {
      return { ok: false, cancelled: false, message: 'Purchases are unavailable in this build.' };
    }

    if (!isConfigured) {
      await initRevenueCat(userId);
    } else if (userId && configuredUserId !== userId) {
      await Purchases.logIn(userId);
      configuredUserId = userId;
    }

    const offerings = await Purchases.getOfferings();
    const targetPackage = findPackage(offerings, packageType);
    if (!targetPackage) {
      return { ok: false, cancelled: false, message: 'That subscription is not available yet.' };
    }

    const result = await Purchases.purchasePackage(targetPackage);
    const nextIsPremium = hasPremiumEntitlement(result.customerInfo);
    const premiumSource = nextIsPremium ? PREMIUM_SOURCE.revenuecat : PREMIUM_SOURCE.none;
    await writePremiumCache(nextIsPremium, premiumSource, userId);
    await syncRevenueCatStatusToSupabase(userId, nextIsPremium).catch(() => {});

    return {
      ok: nextIsPremium,
      isPremium: nextIsPremium,
      premiumSource,
      customerInfo: result.customerInfo,
    };
  } catch (error) {
    const message = friendlyPurchaseError(error);
    if (!message) {
      return { ok: false, cancelled: true };
    }

    if (__DEV__) {
      console.warn('[revenuecat] purchase failed:', error?.message ?? error);
    }
    return { ok: false, cancelled: false, message };
  }
}

export async function restorePurchases(userId) {
  try {
    const Purchases = await getPurchases();
    if (!Purchases) {
      return { ok: false, message: 'Purchases are unavailable in this build.' };
    }

    if (!isConfigured) {
      await initRevenueCat(userId);
    } else if (userId && configuredUserId !== userId) {
      await Purchases.logIn(userId);
      configuredUserId = userId;
    }

    const customerInfo = await Purchases.restorePurchases();
    const revenueCatIsPremium = hasPremiumEntitlement(customerInfo);
    const fallback = revenueCatIsPremium
      ? { isPremium: true, premiumSource: PREMIUM_SOURCE.revenuecat }
      : await getSupabaseAdminPremiumStatus(userId);
    await writePremiumCache(fallback.isPremium, fallback.premiumSource, userId);
    await syncRevenueCatStatusToSupabase(userId, revenueCatIsPremium).catch(() => {});

    return {
      ok: true,
      isPremium: fallback.isPremium,
      premiumSource: fallback.premiumSource,
      message: fallback.isPremium ? 'Premium restored.' : 'No active premium subscription was found.',
      customerInfo,
    };
  } catch (error) {
    if (__DEV__) {
      console.warn('[revenuecat] restore failed:', error?.message ?? error);
    }
    return { ok: false, message: 'Restore is unavailable right now. Please try again.' };
  }
}

export async function getRevenueCatDebugInfo(user = null) {
  if (!__DEV__) {
    return null;
  }

  const supabaseUserId = user?.id ?? configuredUserId ?? null;
  const supabaseEmail = user?.email ?? null;

  try {
    const Purchases = await getPurchases();
    if (!Purchases) {
      const fallback = await getSupabaseAdminPremiumStatus(supabaseUserId);
      return {
        ok: false,
        appUserID: configuredUserId ?? null,
        customerInfo: null,
        entitlements: null,
        isPremiumActive: fallback.isPremium,
        premiumSource: fallback.premiumSource,
        supabaseUserId,
        supabaseEmail,
        message: 'RevenueCat is unavailable in this environment.',
      };
    }

    if (!isConfigured && supabaseUserId) {
      await initRevenueCat(supabaseUserId);
    }

    if (!isConfigured) {
      const fallback = await getSupabaseAdminPremiumStatus(supabaseUserId);
      return {
        ok: false,
        appUserID: configuredUserId ?? null,
        customerInfo: null,
        entitlements: null,
        isPremiumActive: fallback.isPremium,
        premiumSource: fallback.premiumSource,
        supabaseUserId,
        supabaseEmail,
        message: 'RevenueCat is not configured yet.',
      };
    }

    const [appUserID, customerInfo] = await Promise.all([
      Purchases.getAppUserID?.().catch(() => configuredUserId ?? null),
      Purchases.getCustomerInfo(),
    ]);
    const revenueCatPremiumActive = hasPremiumEntitlement(customerInfo);
    const fallback = revenueCatPremiumActive
      ? { isPremium: true, premiumSource: PREMIUM_SOURCE.revenuecat }
      : await getSupabaseAdminPremiumStatus(supabaseUserId);
    const isPremiumActive = revenueCatPremiumActive || fallback.isPremium;

    if (__DEV__) console.log('[RevenueCat] appUserID:', appUserID ?? configuredUserId ?? null);
    if (__DEV__) console.log('[RevenueCat] CustomerInfo entitlements:', customerInfo?.entitlements ?? null);
    if (__DEV__) console.log('[RevenueCat] entitlement "premium" active:', revenueCatPremiumActive);
    if (__DEV__) console.log('[premium] source:', fallback.premiumSource);
    if (__DEV__) console.log('[RevenueCat] Supabase user id:', supabaseUserId);
    if (__DEV__) console.log('[RevenueCat] Supabase email:', supabaseEmail);

    return {
      ok: true,
      appUserID: appUserID ?? configuredUserId ?? null,
      customerInfo,
      entitlements: customerInfo?.entitlements ?? null,
      isPremiumActive,
      premiumSource: fallback.premiumSource,
      supabaseUserId,
      supabaseEmail,
    };
  } catch (error) {
    if (__DEV__) {
      console.warn('[RevenueCat] debug info failed:', error?.message ?? error);
    }

    return {
      ok: false,
      appUserID: configuredUserId ?? null,
      customerInfo: null,
      entitlements: null,
      isPremiumActive: false,
      premiumSource: PREMIUM_SOURCE.none,
      supabaseUserId,
      supabaseEmail,
      message: 'RevenueCat debug info is unavailable.',
    };
  }
}

export async function logRevenueCatDebugStatus(user = null) {
  if (!__DEV__) {
    return;
  }

  try {
    const Purchases = await getPurchases();
    if (!Purchases || !isConfigured) {
      if (__DEV__) console.log('[revenuecat] not configured for this environment.');
      return;
    }

    const [appUserID, customerInfo, offerings] = await Promise.all([
      Purchases.getAppUserID?.().catch(() => configuredUserId ?? null),
      Purchases.getCustomerInfo(),
      Purchases.getOfferings().catch(() => null),
    ]);

    if (__DEV__) console.log('[RevenueCat] appUserID:', appUserID ?? configuredUserId ?? null);
    if (__DEV__) console.log('[RevenueCat] CustomerInfo entitlements:', customerInfo?.entitlements ?? null);
    if (__DEV__) console.log(
      '[RevenueCat] entitlement "premium" active:',
      hasPremiumEntitlement(customerInfo),
    );
    if (__DEV__) console.log('[RevenueCat] Supabase user id:', user?.id ?? configuredUserId ?? null);
    if (__DEV__) console.log('[RevenueCat] Supabase email:', user?.email ?? null);
    if (__DEV__) console.log(
      '[revenuecat] available offerings/packages:',
      offerings?.current?.availablePackages?.map((pkg) => ({
        identifier: pkg.identifier,
        packageType: pkg.packageType,
        product: pkg.product?.identifier,
        price: pkg.product?.priceString,
      })) ?? [],
    );
  } catch (error) {
    console.warn('[revenuecat] debug status failed:', error?.message ?? error);
  }
}
