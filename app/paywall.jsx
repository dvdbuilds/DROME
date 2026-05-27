import { Feather } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAuth } from '@/utils/AuthContext';
import { trackEvent, trackPremiumScreenViewed, trackSubscribed } from '@/utils/analytics';
import { getOfferings, restorePurchases, subscribe } from '@/utils/subscription';

const UI = {
  bg: '#030508',
  panel: 'rgba(18, 23, 33, 0.78)',
  panelSoft: 'rgba(255, 255, 255, 0.045)',
  border: 'rgba(255, 255, 255, 0.10)',
  borderBlue: 'rgba(78, 139, 255, 0.42)',
  text: '#F4F7FF',
  muted: 'rgba(244, 247, 255, 0.60)',
  faint: 'rgba(244, 247, 255, 0.38)',
  blue: '#4E8BFF',
  blue2: '#86B7FF',
  cta: '#EDF4FF',
};

const TYPE = {
  sans: Platform.select({ ios: 'System', android: 'sans-serif', default: 'Arial' }),
  mono: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'Consolas' }),
};

const FEATURES = [
  'Host private CIRCLE rooms',
  'Build accountability with friends',
  'Deeper lock-in receipts',
  'Smarter reminders',
  'Advanced shields coming soon',
  'Deeper insights coming soon',
];

function hasTrial(pkg) {
  return Boolean(pkg?.introPrice);
}

function planPrice(pkg, fallback) {
  return pkg?.priceString ?? fallback;
}

export default function PaywallScreen() {
  const router = useRouter();
  const params = useLocalSearchParams();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const [offerings, setOfferings] = useState({ monthly: null, annual: null });
  const [selectedPlan, setSelectedPlan] = useState('annual');
  const [loadingOfferings, setLoadingOfferings] = useState(true);
  const [busyAction, setBusyAction] = useState(null);
  const [message, setMessage] = useState(null);
  const source =
    typeof params?.source === 'string'
      ? params.source
      : typeof params?.trigger_reason === 'string'
        ? params.trigger_reason
        : 'paywall';
  const featureGate = typeof params?.feature_gate === 'string' ? params.feature_gate : null;

  const stylesThemed = useMemo(
    () =>
      StyleSheet.create({
        root: {
          flex: 1,
          backgroundColor: UI.bg,
        },
        content: {
          paddingTop: Math.max(insets.top, 18) + 16,
          paddingBottom: Math.max(insets.bottom, 18) + 24,
          paddingHorizontal: 22,
        },
        topBar: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: 30,
        },
        wordmark: {
          fontFamily: TYPE.sans,
          fontSize: 13,
          fontWeight: '700',
          letterSpacing: 1.8,
          color: UI.text,
        },
        close: {
          width: 36,
          height: 36,
          borderRadius: 18,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'rgba(255, 255, 255, 0.055)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        eyebrow: {
          fontFamily: TYPE.mono,
          fontSize: 10,
          letterSpacing: 0.8,
          textTransform: 'uppercase',
          color: UI.blue2,
        },
        headline: {
          marginTop: 12,
          fontFamily: TYPE.sans,
          fontSize: 34,
          lineHeight: 39,
          fontWeight: '400',
          color: UI.text,
          letterSpacing: 0,
        },
        subtext: {
          marginTop: 12,
          fontFamily: TYPE.sans,
          fontSize: 14,
          lineHeight: 21,
          color: UI.muted,
        },
        featureList: {
          gap: 10,
          marginTop: 28,
          marginBottom: 24,
        },
        featureRow: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
        },
        featureIcon: {
          width: 24,
          height: 24,
          borderRadius: 12,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'rgba(78, 139, 255, 0.10)',
        },
        featureText: {
          flex: 1,
          fontFamily: TYPE.sans,
          fontSize: 13,
          lineHeight: 18,
          color: UI.text,
        },
        plans: {
          gap: 12,
        },
        plan: {
          minHeight: 86,
          padding: 16,
          borderRadius: 22,
          backgroundColor: UI.panel,
          borderWidth: 1,
          borderColor: UI.border,
        },
        planSelected: {
          borderColor: UI.borderBlue,
          shadowColor: UI.blue,
          shadowOpacity: 0.18,
          shadowRadius: 18,
          shadowOffset: { width: 0, height: 0 },
        },
        planHeader: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
        },
        planName: {
          fontFamily: TYPE.sans,
          fontSize: 15,
          fontWeight: '600',
          color: UI.text,
        },
        planPrice: {
          fontFamily: TYPE.sans,
          fontSize: 20,
          fontWeight: '600',
          color: UI.text,
        },
        planMeta: {
          marginTop: 7,
          fontFamily: TYPE.sans,
          fontSize: 12,
          lineHeight: 17,
          color: UI.muted,
        },
        badges: {
          flexDirection: 'row',
          flexWrap: 'wrap',
          gap: 8,
          marginTop: 10,
        },
        badge: {
          paddingHorizontal: 9,
          paddingVertical: 5,
          borderRadius: 999,
          backgroundColor: 'rgba(78, 139, 255, 0.12)',
          borderWidth: 1,
          borderColor: 'rgba(78, 139, 255, 0.24)',
        },
        badgeText: {
          fontFamily: TYPE.mono,
          fontSize: 9,
          color: UI.blue2,
          textTransform: 'uppercase',
        },
        info: {
          marginTop: 14,
          padding: 12,
          borderRadius: 16,
          backgroundColor: UI.panelSoft,
          borderWidth: 1,
          borderColor: UI.border,
        },
        infoText: {
          fontFamily: TYPE.sans,
          fontSize: 12,
          lineHeight: 17,
          color: UI.muted,
        },
        primary: {
          height: 54,
          borderRadius: 27,
          alignItems: 'center',
          justifyContent: 'center',
          marginTop: 24,
          backgroundColor: UI.cta,
          shadowColor: UI.blue,
          shadowOpacity: 0.24,
          shadowRadius: 18,
          shadowOffset: { width: 0, height: 8 },
        },
        disabled: {
          opacity: 0.55,
        },
        primaryText: {
          fontFamily: TYPE.sans,
          fontSize: 14,
          fontWeight: '600',
          color: '#08111F',
        },
        secondary: {
          height: 46,
          borderRadius: 23,
          alignItems: 'center',
          justifyContent: 'center',
          marginTop: 10,
          borderWidth: 1,
          borderColor: UI.border,
          backgroundColor: 'rgba(255, 255, 255, 0.035)',
        },
        secondaryText: {
          fontFamily: TYPE.sans,
          fontSize: 13,
          color: UI.text,
        },
        link: {
          height: 42,
          alignItems: 'center',
          justifyContent: 'center',
          marginTop: 8,
        },
        linkText: {
          fontFamily: TYPE.sans,
          fontSize: 13,
          color: UI.muted,
        },
        message: {
          marginTop: 12,
          fontFamily: TYPE.sans,
          fontSize: 12,
          lineHeight: 17,
          color: UI.muted,
          textAlign: 'center',
        },
      }),
    [insets],
  );

  useEffect(() => {
    trackPremiumScreenViewed(user?.id, source);
    trackEvent('paywall_viewed', { source, feature_gate: featureGate });
    let cancelled = false;

    async function loadOfferings() {
      setLoadingOfferings(true);
      const result = await getOfferings();
      if (cancelled) {
        return;
      }

      setOfferings({
        monthly: result.monthly,
        annual: result.annual,
      });
      if (result.annual) {
        setSelectedPlan('annual');
      } else if (result.monthly) {
        setSelectedPlan('monthly');
      }
      setMessage(result.ok ? null : __DEV__ ? result.message : "Couldn't load plans right now.");
      setLoadingOfferings(false);
    }

    void loadOfferings();

    return () => {
      cancelled = true;
    };
  }, [featureGate, source, user?.id]);

  function leavePaywall() {
    if (router.canGoBack?.()) {
      router.back();
    } else {
      router.replace('/(app)');
    }
  }

  async function onContinue() {
    const selectedPackage = selectedPlan === 'annual' ? offerings.annual : offerings.monthly;
    if (!selectedPackage) {
      setMessage("Couldn't load plans right now.");
      return;
    }

    setMessage(null);
    setBusyAction('subscribe');
    trackEvent('premium_upgrade_tapped', {
      source,
      package_type: selectedPlan,
      feature_gate: featureGate,
    });
    trackEvent('premium_purchase_started', {
      source,
      package_type: selectedPlan,
      feature_gate: featureGate,
    });
    const result = await subscribe(selectedPlan, user?.id);
    setBusyAction(null);

    if (result.cancelled) {
      return;
    }

    if (result.ok) {
      trackEvent('premium_purchase_completed', {
        source,
        package_type: selectedPlan,
        feature_gate: featureGate,
      });
      setMessage('Premium unlocked.');
      trackSubscribed(user?.id, selectedPlan, selectedPackage?.priceString, null);
      leavePaywall();
      return;
    }

    trackEvent('premium_purchase_failed', {
      source,
      package_type: selectedPlan,
      feature_gate: featureGate,
    });
    setMessage(__DEV__ ? result.message ?? "Couldn't complete that right now." : "Couldn't complete that right now.");
  }

  async function onRestore() {
    setMessage(null);
    setBusyAction('restore');
    trackEvent('premium_restore_tapped', { source, feature_gate: featureGate });
    const result = await restorePurchases(user?.id);
    setBusyAction(null);

    if (result.ok && result.isPremium) {
      trackEvent('premium_restore_completed', { source, feature_gate: featureGate });
      setMessage('Purchases restored.');
      return;
    }

    trackEvent('premium_restore_failed', { source, feature_gate: featureGate });
    setMessage(__DEV__ ? result.message ?? "Couldn't complete that right now." : "Couldn't complete that right now.");
  }

  const monthly = offerings.monthly;
  const annual = offerings.annual;
  const hasRealOfferings = Boolean(monthly || annual);
  const selectedPackage = selectedPlan === 'annual' ? annual : monthly;

  return (
    <View style={stylesThemed.root}>
      <ScrollView contentContainerStyle={stylesThemed.content} showsVerticalScrollIndicator={false}>
        <View style={stylesThemed.topBar}>
          <Text style={stylesThemed.wordmark}>DROME</Text>
          <Pressable style={stylesThemed.close} onPress={leavePaywall}>
            <Feather name="x" size={18} color={UI.text} />
          </Pressable>
        </View>

        <Text style={stylesThemed.eyebrow}>Premium</Text>
        <Text style={stylesThemed.headline}>DROME Premium</Text>
        <Text style={stylesThemed.subtext}>More accountability. Deeper execution support.</Text>

        <View style={stylesThemed.featureList}>
          {FEATURES.map((feature) => (
            <View key={feature} style={stylesThemed.featureRow}>
              <View style={stylesThemed.featureIcon}>
                <Feather name="check" size={14} color={UI.blue2} />
              </View>
              <Text style={stylesThemed.featureText}>{feature}</Text>
            </View>
          ))}
        </View>

        {loadingOfferings ? (
          <View style={stylesThemed.info}>
            <ActivityIndicator color={UI.blue} />
            <Text style={stylesThemed.infoText}>Loading plans...</Text>
          </View>
        ) : (
          <View style={stylesThemed.plans}>
            {monthly ? (
              <Pressable
                style={[stylesThemed.plan, selectedPlan === 'monthly' && stylesThemed.planSelected]}
                onPress={() => setSelectedPlan('monthly')}>
                <View style={stylesThemed.planHeader}>
                  <Text style={stylesThemed.planName}>Monthly</Text>
                  <Text style={stylesThemed.planPrice}>{planPrice(monthly, '')}</Text>
                </View>
                <Text style={stylesThemed.planMeta}>Premium access billed monthly.</Text>
                {hasTrial(monthly) && (
                  <View style={stylesThemed.badges}>
                    <View style={stylesThemed.badge}>
                      <Text style={stylesThemed.badgeText}>Trial</Text>
                    </View>
                  </View>
                )}
              </Pressable>
            ) : null}

            {annual ? (
              <Pressable
                style={[stylesThemed.plan, selectedPlan === 'annual' && stylesThemed.planSelected]}
                onPress={() => setSelectedPlan('annual')}>
                <View style={stylesThemed.planHeader}>
                  <Text style={stylesThemed.planName}>Annual</Text>
                  <Text style={stylesThemed.planPrice}>{planPrice(annual, '')}</Text>
                </View>
                <Text style={stylesThemed.planMeta}>
                  {annual?.pricePerMonthString
                    ? `${annual.pricePerMonthString} / month equivalent.`
                    : 'Best value for long-term accountability.'}
                </Text>
                <View style={stylesThemed.badges}>
                  <View style={stylesThemed.badge}>
                    <Text style={stylesThemed.badgeText}>Best value</Text>
                  </View>
                  {hasTrial(annual) && (
                    <View style={stylesThemed.badge}>
                      <Text style={stylesThemed.badgeText}>Trial</Text>
                    </View>
                  )}
                </View>
              </Pressable>
            ) : null}
          </View>
        )}

        {!hasRealOfferings && !loadingOfferings ? (
          <View style={stylesThemed.info}>
            <Text style={stylesThemed.infoText}>
              Could not load plans right now. You can still use DROME and come back later.
            </Text>
          </View>
        ) : null}

        <Pressable
          style={[stylesThemed.primary, (!selectedPackage || loadingOfferings || Boolean(busyAction)) && stylesThemed.disabled]}
          disabled={Boolean(busyAction) || loadingOfferings || !selectedPackage}
          onPress={onContinue}>
          {busyAction === 'subscribe' ? (
            <ActivityIndicator color="#08111F" />
          ) : (
            <Text style={stylesThemed.primaryText}>Upgrade to Premium</Text>
          )}
        </Pressable>

        <Pressable style={stylesThemed.secondary} disabled={Boolean(busyAction)} onPress={leavePaywall}>
          <Text style={stylesThemed.secondaryText}>Not now</Text>
        </Pressable>

        <Pressable
          style={stylesThemed.link}
          disabled={Boolean(busyAction)}
          onPress={onRestore}>
          {busyAction === 'restore' ? (
            <ActivityIndicator color={UI.text} />
          ) : (
            <Text style={stylesThemed.linkText}>Restore purchases</Text>
          )}
        </Pressable>

        {message ? <Text style={stylesThemed.message}>{message}</Text> : null}
      </ScrollView>
    </View>
  );
}
