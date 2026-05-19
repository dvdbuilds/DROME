import { Feather } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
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
import { trackPremiumScreenViewed, trackSubscribed } from '@/utils/analytics';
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
  'AI-powered breakdowns',
  'Smarter task selection',
  'Personalized re-entry messages',
  'Better adaptive support',
  'Priority intelligence features',
];

function hasTrial(pkg) {
  return Boolean(pkg?.introPrice);
}

function planPrice(pkg, fallback) {
  return pkg?.priceString ?? fallback;
}

export default function PaywallScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const [offerings, setOfferings] = useState({ monthly: null, annual: null });
  const [selectedPlan, setSelectedPlan] = useState('annual');
  const [loadingOfferings, setLoadingOfferings] = useState(true);
  const [busyAction, setBusyAction] = useState(null);
  const [message, setMessage] = useState(null);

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
    trackPremiumScreenViewed(user?.id, 'paywall');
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
      setMessage(result.ok ? null : result.message);
      setLoadingOfferings(false);
    }

    void loadOfferings();

    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  function leavePaywall() {
    if (router.canGoBack?.()) {
      router.back();
    } else {
      router.replace('/(app)');
    }
  }

  async function onContinue() {
    setMessage(null);
    setBusyAction('subscribe');
    const result = await subscribe(selectedPlan, user?.id);
    setBusyAction(null);

    if (result.cancelled) {
      return;
    }

    if (result.ok) {
      const selectedPackage = selectedPlan === 'annual' ? offerings.annual : offerings.monthly;
      trackSubscribed(user?.id, selectedPlan, selectedPackage?.price ?? selectedPackage?.priceString, null);
      leavePaywall();
      return;
    }

    setMessage(result.message ?? 'Premium is unavailable right now.');
  }

  async function onRestore() {
    setMessage(null);
    setBusyAction('restore');
    const result = await restorePurchases(user?.id);
    setBusyAction(null);

    if (result.ok && result.isPremium) {
      setMessage('Premium restored.');
      return;
    }

    setMessage(result.message ?? 'No active premium subscription was found.');
  }

  const monthly = offerings.monthly;
  const annual = offerings.annual;
  const hasRealOfferings = Boolean(monthly || annual);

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
        <Text style={stylesThemed.headline}>Keep DROME adapting to you.</Text>
        <Text style={stylesThemed.subtext}>
          Premium unlocks deeper breakdowns, smarter task selection, and better recovery when momentum drops.
        </Text>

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
          </View>
        ) : (
          <View style={stylesThemed.plans}>
            <Pressable
              style={[stylesThemed.plan, selectedPlan === 'monthly' && stylesThemed.planSelected]}
              onPress={() => setSelectedPlan('monthly')}>
              <View style={stylesThemed.planHeader}>
                <Text style={stylesThemed.planName}>Monthly</Text>
                <Text style={stylesThemed.planPrice}>{planPrice(monthly, 'Testing')}</Text>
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

            <Pressable
              style={[stylesThemed.plan, selectedPlan === 'annual' && stylesThemed.planSelected]}
              onPress={() => setSelectedPlan('annual')}>
              <View style={stylesThemed.planHeader}>
                <Text style={stylesThemed.planName}>Annual</Text>
                <Text style={stylesThemed.planPrice}>{planPrice(annual, 'Testing')}</Text>
              </View>
              <Text style={stylesThemed.planMeta}>
                {annual?.pricePerMonthString
                  ? `${annual.pricePerMonthString} / month equivalent.`
                  : 'Best for long-term adaptive support.'}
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
          </View>
        )}

        {!hasRealOfferings && !loadingOfferings && (
          <View style={stylesThemed.info}>
            <Text style={stylesThemed.infoText}>
              RevenueCat offerings are not available in this build yet, so placeholder pricing is shown for testing.
            </Text>
          </View>
        )}

        <Pressable
          style={stylesThemed.primary}
          disabled={Boolean(busyAction) || loadingOfferings}
          onPress={onContinue}>
          {busyAction === 'subscribe' ? (
            <ActivityIndicator color="#08111F" />
          ) : (
            <Text style={stylesThemed.primaryText}>Continue</Text>
          )}
        </Pressable>

        <Pressable
          style={stylesThemed.secondary}
          disabled={Boolean(busyAction)}
          onPress={onRestore}>
          {busyAction === 'restore' ? (
            <ActivityIndicator color={UI.text} />
          ) : (
            <Text style={stylesThemed.secondaryText}>Restore purchases</Text>
          )}
        </Pressable>

        <Pressable style={stylesThemed.link} onPress={leavePaywall}>
          <Text style={stylesThemed.linkText}>Maybe later</Text>
        </Pressable>

        {message ? <Text style={stylesThemed.message}>{message}</Text> : null}
      </ScrollView>
    </View>
  );
}
