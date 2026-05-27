import { Feather } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useEffect } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { usePremium } from '@/hooks/usePremium';
import { trackEvent } from '@/utils/analytics';

const UI = {
  panel: 'rgba(18, 23, 33, 0.78)',
  border: 'rgba(255, 255, 255, 0.10)',
  text: '#F4F7FF',
  muted: 'rgba(244, 247, 255, 0.58)',
  blue: '#4E8BFF',
  cta: '#EDF4FF',
};

export default function PremiumGate({ featureName = 'this feature', children, fallback }) {
  const router = useRouter();
  const { isPremium, loading } = usePremium();

  useEffect(() => {
    if (!loading && !isPremium && !fallback) {
      trackEvent('premium_gate_shown', { source: 'premium_gate', feature_gate: featureName });
    }
  }, [fallback, featureName, isPremium, loading]);

  if (loading) {
    return (
      <View style={styles.loading}>
        <ActivityIndicator color={UI.blue} />
      </View>
    );
  }

  if (isPremium) {
    return children;
  }

  if (fallback) {
    return fallback;
  }

  return (
    <View style={styles.card}>
      <View style={styles.icon}>
        <Feather name="zap" size={16} color={UI.blue} />
      </View>
      <Text style={styles.title}>Premium unlocks {featureName}.</Text>
      <Text style={styles.body}>More accountability. Deeper execution support. Upgrade when you are ready.</Text>
      <Pressable
        style={styles.button}
        onPress={() => {
          trackEvent('premium_upgrade_tapped', { source: 'premium_gate', feature_gate: featureName });
          router.push({ pathname: '/paywall', params: { source: 'premium_gate', feature_gate: featureName } });
        }}>
        <Text style={styles.buttonText}>See Premium</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  loading: {
    minHeight: 80,
    alignItems: 'center',
    justifyContent: 'center',
  },
  card: {
    padding: 16,
    borderRadius: 20,
    backgroundColor: UI.panel,
    borderWidth: 1,
    borderColor: UI.border,
  },
  icon: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
    backgroundColor: 'rgba(78, 139, 255, 0.10)',
    borderWidth: 1,
    borderColor: 'rgba(78, 139, 255, 0.24)',
  },
  title: {
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '600',
    color: UI.text,
  },
  body: {
    marginTop: 6,
    fontSize: 13,
    lineHeight: 19,
    color: UI.muted,
  },
  button: {
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 14,
    backgroundColor: UI.cta,
  },
  buttonText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#07101E',
  },
});
