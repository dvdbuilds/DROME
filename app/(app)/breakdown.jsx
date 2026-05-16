import { Feather } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeInUp } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { fonts } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

export default function BreakdownScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const { title, category, difficulty } = useLocalSearchParams();

  return (
    <View
      style={[
        styles.root,
        {
          backgroundColor: colors.background,
          paddingTop: insets.top + 8,
          paddingBottom: insets.bottom,
        },
      ]}>
      <Animated.View entering={FadeInUp.duration(350)} style={styles.header}>
        <Pressable onPress={() => router.back()} hitSlop={12} style={styles.back}>
          <Feather name="arrow-left" size={22} color={colors.text} />
        </Pressable>
        <Text style={[styles.headerLabel, { color: colors.textMuted }]}>Breakdown</Text>
        <View style={styles.back} />
      </Animated.View>

      <Animated.View entering={FadeInUp.duration(400).delay(80)} style={styles.body}>
        <Text style={[styles.category, { color: colors.textMuted }]}>{category}</Text>
        <Text style={[styles.title, { color: colors.text }]}>{title}</Text>
        <Text style={[styles.meta, { color: colors.textMuted }]}>
          Difficulty {difficulty} · Micro-steps coming next
        </Text>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    paddingHorizontal: 20,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 32,
  },
  back: {
    width: 40,
  },
  headerLabel: {
    fontFamily: fonts.mono,
    fontSize: 11,
    letterSpacing: 1.2,
    textTransform: 'uppercase',
  },
  body: {
    gap: 12,
  },
  category: {
    fontFamily: fonts.mono,
    fontSize: 10,
    letterSpacing: 1.2,
    textTransform: 'uppercase',
  },
  title: {
    fontFamily: fonts.display,
    fontSize: 26,
    lineHeight: 34,
  },
  meta: {
    fontFamily: fonts.mono,
    fontSize: 12,
    marginTop: 8,
  },
});
