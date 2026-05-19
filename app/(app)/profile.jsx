import * as Clipboard from 'expo-clipboard';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { fonts } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useAuth } from '@/utils/AuthContext';
import { getRevenueCatDebugInfo } from '@/utils/subscription';

export default function ProfileScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const userEmail = user?.email ?? null;
  const [revenueCatDebug, setRevenueCatDebug] = useState(null);
  const [copyStatus, setCopyStatus] = useState('');

  useEffect(() => {
    if (!__DEV__) {
      return undefined;
    }

    let isMounted = true;

    async function loadRevenueCatDebug() {
      const nextDebugInfo = await getRevenueCatDebugInfo({ id: userId, email: userEmail });
      if (isMounted) {
        setRevenueCatDebug(nextDebugInfo);
      }
    }

    void loadRevenueCatDebug();

    return () => {
      isMounted = false;
    };
  }, [userEmail, userId]);

  async function copyRevenueCatId() {
    const appUserID = revenueCatDebug?.appUserID;
    if (!appUserID) {
      return;
    }

    await Clipboard.setStringAsync(appUserID);
    setCopyStatus('Copied');
  }

  return (
    <View style={[styles.root, { backgroundColor: colors.background, paddingTop: insets.top + 24 }]}>
      <Text style={[styles.label, { color: colors.textMuted }]}>Profile</Text>
      <Text style={[styles.title, { color: colors.text }]}>Coming soon</Text>
      {__DEV__ ? (
        <View style={[styles.devPanel, { borderColor: colors.border, backgroundColor: colors.surface }]}>
          <Text style={[styles.devPanelLabel, { color: colors.textMuted }]}>Development</Text>
          <Text selectable style={[styles.debugLine, { color: colors.text }]}>
            RevenueCat ID: {revenueCatDebug?.appUserID ?? 'Loading...'}
          </Text>
          <Text selectable style={[styles.debugMeta, { color: colors.textMuted }]}>
            Premium active: {revenueCatDebug?.isPremiumActive ? 'Yes' : 'No'}
          </Text>
          <Text selectable style={[styles.debugMeta, { color: colors.textMuted }]}>
            Premium source: {revenueCatDebug?.premiumSource ?? 'Unknown'}
          </Text>
          <Text selectable style={[styles.debugMeta, { color: colors.textMuted }]}>
            Supabase ID: {revenueCatDebug?.supabaseUserId ?? userId ?? 'Unknown'}
          </Text>
          <Text selectable style={[styles.debugMeta, { color: colors.textMuted }]}>
            Email: {revenueCatDebug?.supabaseEmail ?? userEmail ?? 'Unknown'}
          </Text>
          {revenueCatDebug?.message ? (
            <Text style={[styles.debugMeta, { color: colors.textMuted }]}>{revenueCatDebug.message}</Text>
          ) : null}
          <View style={styles.devActions}>
            <Pressable
              style={[styles.devButton, { borderColor: colors.border, backgroundColor: colors.background }]}
              onPress={() => router.push('/paywall')}>
              <Text style={[styles.devButtonText, { color: colors.text }]}>Open Paywall</Text>
            </Pressable>
            <Pressable
              disabled={!revenueCatDebug?.appUserID}
              style={[
                styles.devButton,
                {
                  borderColor: colors.border,
                  backgroundColor: colors.background,
                  opacity: revenueCatDebug?.appUserID ? 1 : 0.45,
                },
              ]}
              onPress={copyRevenueCatId}>
              <Text style={[styles.devButtonText, { color: colors.text }]}>
                {copyStatus || 'Copy ID'}
              </Text>
            </Pressable>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, paddingHorizontal: 20 },
  label: { fontFamily: fonts.mono, fontSize: 10, letterSpacing: 1.2, textTransform: 'uppercase', marginBottom: 8 },
  title: { fontFamily: fonts.display, fontSize: 24 },
  devPanel: {
    borderRadius: 18,
    borderWidth: 1,
    marginTop: 24,
    padding: 14,
  },
  devPanelLabel: {
    fontFamily: fonts.monoMedium,
    fontSize: 10,
    fontWeight: '600',
    letterSpacing: 0.8,
    marginBottom: 10,
    textTransform: 'uppercase',
  },
  debugLine: {
    fontFamily: fonts.monoMedium,
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 18,
    marginBottom: 8,
  },
  debugMeta: {
    fontFamily: fonts.body,
    fontSize: 12,
    lineHeight: 18,
    marginBottom: 4,
  },
  devActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 12,
  },
  devButton: {
    flex: 1,
    height: 44,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  devButtonText: {
    fontFamily: fonts.monoMedium,
    fontSize: 13,
    fontWeight: '600',
  },
});
