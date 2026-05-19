import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { fonts } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

export default function ProfileScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();

  return (
    <View style={[styles.root, { backgroundColor: colors.background, paddingTop: insets.top + 24 }]}>
      <Text style={[styles.label, { color: colors.textMuted }]}>Profile</Text>
      <Text style={[styles.title, { color: colors.text }]}>Coming soon</Text>
      {__DEV__ ? (
        <Pressable
          style={[styles.devButton, { borderColor: colors.border, backgroundColor: colors.surface }]}
          onPress={() => router.push('/paywall')}>
          <Text style={[styles.devButtonText, { color: colors.text }]}>Open Paywall</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, paddingHorizontal: 20 },
  label: { fontFamily: fonts.mono, fontSize: 10, letterSpacing: 1.2, textTransform: 'uppercase', marginBottom: 8 },
  title: { fontFamily: fonts.display, fontSize: 24 },
  devButton: {
    height: 44,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 24,
  },
  devButtonText: {
    fontFamily: fonts.monoMedium,
    fontSize: 13,
    fontWeight: '600',
  },
});
