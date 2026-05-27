import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useNetworkStatus } from '@/utils/networkStatus';

export default function OfflineBanner() {
  const insets = useSafeAreaInsets();
  const { isOnline } = useNetworkStatus();

  if (isOnline) {
    return null;
  }

  return (
    <View pointerEvents="none" style={[styles.wrap, { paddingTop: Math.max(insets.top, 8) + 6 }]}>
      <View style={styles.banner}>
        <Text style={styles.text}>You are offline. Changes will sync when you reconnect.</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 999,
    paddingHorizontal: 16,
  },
  banner: {
    minHeight: 38,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(134,183,255,0.26)',
    backgroundColor: 'rgba(8,15,28,0.94)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  text: {
    color: '#EDF4FF',
    fontSize: 12,
    lineHeight: 17,
    textAlign: 'center',
    fontWeight: '600',
  },
});
