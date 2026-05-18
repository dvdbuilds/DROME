import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import { Platform } from 'react-native';

import { supabase } from './supabase';

const PREMIUM_ENTITLEMENT = 'premium';
const PREMIUM_CACHE_KEY = 'drome_premium_status';
const PREMIUM_CACHE_TTL_MS = 5 * 60 * 1000;
const REVENUECAT_KEY = process.env.EXPO_PUBLIC_REVENUECAT_KEY;

let PurchasesModule = null;
let isConfigured = false;
let configuredUserId = null;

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

async function readPremiumCache() {
  try {
    const raw = await AsyncStorage.getItem(PREMIUM_CACHE_KEY);
    if (!raw) {
      return null;
    }

    const cached = JSON.parse(raw);
    if (!cached?.expiresAt || Date.now() > cached.expiresAt) {
      return null;
    }

    return Boolean(cached.isPremium);
  } catch {
    return null;
  }
}

async function writePremiumCache(nextIsPremium) {
  await AsyncStorage.setItem(
    PREMIUM_CACHE_KEY,
    JSON.stringify({
      isPremium: Boolean(nextIsPremium),
      cachedAt: Date.now(),
      expiresAt: Date.now() + PREMIUM_CACHE_TTL_MS,
    }),
  );
}

async function syncSubscriptionToSupabase(userId, nextIsPremium) {
  if (!userId) {
    return;
  }

  const { error } = await supabase
    .from('users')
    .update({ subscription: nextIsPremium ? 'premium' : 'free' })
    .eq('id', userId);

  if (error) {
    throw error;
  }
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
      void logRevenueCatDebugStatus();
    }

    return { ok: true };
  } catch (error) {
    if (__DEV__) {
      console.warn('[revenuecat] init failed:', error?.message ?? error);
    }
    return { ok: false, message: 'RevenueCat could not initialize.' };
  }
}

export async function isPremium() {
  const cached = await readPremiumCache();
  if (cached !== null) {
    return cached;
  }

  try {
    const Purchases = await getPurchases();
    if (!Purchases) {
      await writePremiumCache(false);
      return false;
    }

    if (!isConfigured) {
      const initResult = await initRevenueCat();
      if (!initResult.ok) {
        await writePremiumCache(false);
        return false;
      }
    }

    const customerInfo = await Purchases.getCustomerInfo();
    const nextIsPremium = hasPremiumEntitlement(customerInfo);
    await writePremiumCache(nextIsPremium);
    return nextIsPremium;
  } catch (error) {
    if (__DEV__) {
      console.warn('[revenuecat] premium check failed:', error?.message ?? error);
    }
    await writePremiumCache(false);
    return false;
  }
}

export async function refreshPremiumStatus(userId) {
  try {
    const Purchases = await getPurchases();
    if (!Purchases) {
      await writePremiumCache(false);
      await syncSubscriptionToSupabase(userId, false).catch(() => {});
      return { ok: true, isPremium: false };
    }

    if (!isConfigured) {
      await initRevenueCat(userId);
    } else if (userId && configuredUserId !== userId) {
      await Purchases.logIn(userId);
      configuredUserId = userId;
    }

    const customerInfo = await Purchases.getCustomerInfo();
    const nextIsPremium = hasPremiumEntitlement(customerInfo);
    await writePremiumCache(nextIsPremium);
    await syncSubscriptionToSupabase(userId, nextIsPremium).catch((error) => {
      if (__DEV__) {
        console.warn('[revenuecat] subscription sync failed:', error?.message ?? error);
      }
    });

    return { ok: true, isPremium: nextIsPremium, customerInfo };
  } catch (error) {
    if (__DEV__) {
      console.warn('[revenuecat] refresh failed:', error?.message ?? error);
    }
    return { ok: false, isPremium: false, message: 'Could not refresh subscription.' };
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
      console.log('[revenuecat] offerings/packages:', packages);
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
    await writePremiumCache(nextIsPremium);
    await syncSubscriptionToSupabase(userId, nextIsPremium).catch(() => {});

    return { ok: nextIsPremium, isPremium: nextIsPremium, customerInfo: result.customerInfo };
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
    const nextIsPremium = hasPremiumEntitlement(customerInfo);
    await writePremiumCache(nextIsPremium);
    await syncSubscriptionToSupabase(userId, nextIsPremium).catch(() => {});

    return {
      ok: true,
      isPremium: nextIsPremium,
      message: nextIsPremium ? 'Premium restored.' : 'No active premium subscription was found.',
      customerInfo,
    };
  } catch (error) {
    if (__DEV__) {
      console.warn('[revenuecat] restore failed:', error?.message ?? error);
    }
    return { ok: false, message: 'Restore is unavailable right now. Please try again.' };
  }
}

export async function logRevenueCatDebugStatus() {
  if (!__DEV__) {
    return;
  }

  try {
    const Purchases = await getPurchases();
    if (!Purchases || !isConfigured) {
      console.log('[revenuecat] not configured for this environment.');
      return;
    }

    const [customerInfo, offerings] = await Promise.all([
      Purchases.getCustomerInfo(),
      Purchases.getOfferings().catch(() => null),
    ]);

    console.log(
      '[revenuecat] premium entitlement active:',
      hasPremiumEntitlement(customerInfo),
    );
    console.log(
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
