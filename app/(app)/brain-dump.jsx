import { Feather } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { fonts } from '@/constants/theme';

export default function BrainDumpScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();

  return (
    <View style={[styles.root, { paddingTop: insets.top + 12 }]}>
      <View style={styles.header}>
        <Text style={styles.wordmark}>DROME</Text>
        <Pressable hitSlop={12} onPress={() => router.back()} style={styles.close}>
          <Feather name="x" size={18} color="#F4F7FF" />
        </Pressable>
      </View>
      <Text style={styles.title}>Brain dump</Text>
      <Text style={styles.copy}>This space is ready for the next pass.</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#030508',
    paddingHorizontal: 20,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 28,
  },
  wordmark: {
    fontFamily: fonts.displayExtra,
    fontSize: 15,
    letterSpacing: 3,
    color: '#F4F7FF',
  },
  close: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.07)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.10)',
  },
  title: {
    fontFamily: fonts.display,
    fontSize: 28,
    lineHeight: 34,
    color: '#F4F7FF',
    marginBottom: 8,
  },
  copy: {
    fontFamily: fonts.mono,
    fontSize: 12,
    lineHeight: 18,
    color: 'rgba(244, 247, 255, 0.58)',
  },
});
