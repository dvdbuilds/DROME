import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { fonts } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

export default function InsightsScreen() {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();

  return (
    <View style={[styles.root, { backgroundColor: colors.background, paddingTop: insets.top + 24 }]}>
      <Text style={[styles.label, { color: colors.textMuted }]}>Insights</Text>
      <Text style={[styles.title, { color: colors.text }]}>Coming soon</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, paddingHorizontal: 20 },
  label: { fontFamily: fonts.mono, fontSize: 10, letterSpacing: 1.2, textTransform: 'uppercase', marginBottom: 8 },
  title: { fontFamily: fonts.display, fontSize: 24 },
});
