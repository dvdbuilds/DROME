import { Feather, MaterialCommunityIcons } from '@expo/vector-icons';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useEffect, useMemo, useState } from 'react';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { trackEvent } from '@/utils/analytics';

const UI = {
  border: 'rgba(255, 255, 255, 0.10)',
  borderStrong: 'rgba(112, 160, 255, 0.36)',
  text: '#F4F7FF',
  muted: 'rgba(244, 247, 255, 0.58)',
  faint: 'rgba(244, 247, 255, 0.34)',
  blue: '#4E8BFF',
  blue2: '#86B7FF',
};

export default function FloatingActionMenu({ onBrainDump, onFlowState }) {
  const insets = useSafeAreaInsets();
  const [isOpen, setIsOpen] = useState(false);
  const progress = useSharedValue(0);

  useEffect(() => {
    progress.value = withTiming(isOpen ? 1 : 0, { duration: 190 });
  }, [isOpen, progress]);

  const menuStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [
      { translateY: (1 - progress.value) * 14 },
      { scale: 0.96 + progress.value * 0.04 },
    ],
  }));

  const brainStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ translateY: (1 - progress.value) * 10 }],
  }));

  const flowStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ translateY: (1 - progress.value) * 18 }],
  }));

  const styles = useMemo(() => createStyles(insets.bottom), [insets.bottom]);

  function toggleMenu() {
    setIsOpen((open) => {
      const next = !open;
      if (next) trackEvent('floating_action_menu_opened', { source: 'home' });
      return next;
    });
  }

  function selectAction(action, handler) {
    trackEvent('floating_action_selected', { action });
    setIsOpen(false);
    handler?.();
  }

  return (
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      {isOpen ? <Pressable style={styles.backdrop} onPress={() => setIsOpen(false)} /> : null}
      {isOpen ? (
        <Animated.View pointerEvents="box-none" style={[styles.menu, menuStyle]}>
          <Animated.View style={brainStyle}>
            <Pressable style={styles.menuItem} onPress={() => selectAction('brain_dump', onBrainDump)}>
              <View style={styles.iconWrap}>
                <MaterialCommunityIcons name="brain" size={19} color={UI.blue2} />
              </View>
              <View style={styles.copy}>
                <Text style={styles.title}>Brain Dump</Text>
                <Text style={styles.subtext}>Unload the chaos</Text>
              </View>
            </Pressable>
          </Animated.View>
          <Animated.View style={flowStyle}>
            <Pressable style={styles.menuItem} onPress={() => selectAction('flow_state', onFlowState)}>
              <View style={styles.iconWrap}>
                <Feather name="zap" size={18} color={UI.blue2} />
              </View>
              <View style={styles.copy}>
                <Text style={styles.title}>Flow State</Text>
                <Text style={styles.subtext}>Lock in now</Text>
              </View>
            </Pressable>
          </Animated.View>
        </Animated.View>
      ) : null}

      <Pressable accessibilityLabel="Open quick actions" hitSlop={10} onPress={toggleMenu} style={styles.mainButton}>
        <Feather name={isOpen ? 'x' : 'plus'} size={23} color={UI.blue2} />
      </Pressable>
    </View>
  );
}

function createStyles(bottomInset) {
  return StyleSheet.create({
    backdrop: {
      ...StyleSheet.absoluteFillObject,
      backgroundColor: 'rgba(0, 0, 0, 0.18)',
    },
    menu: {
      position: 'absolute',
      right: 20,
      bottom: Math.max(bottomInset, 10) + 146,
      gap: 10,
    },
    menuItem: {
      width: 210,
      minHeight: 62,
      borderRadius: 18,
      borderWidth: 1,
      borderColor: UI.borderStrong,
      backgroundColor: 'rgba(8, 12, 20, 0.96)',
      paddingHorizontal: 13,
      paddingVertical: 11,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 11,
      shadowColor: UI.blue,
      shadowOpacity: 0.22,
      shadowRadius: 18,
      shadowOffset: { width: 0, height: 8 },
    },
    iconWrap: {
      width: 34,
      height: 34,
      borderRadius: 17,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: 'rgba(78, 139, 255, 0.11)',
      borderWidth: 1,
      borderColor: 'rgba(134, 183, 255, 0.20)',
    },
    copy: {
      flex: 1,
    },
    title: {
      fontSize: 14,
      fontWeight: '600',
      color: UI.text,
    },
    subtext: {
      marginTop: 3,
      fontSize: 11,
      color: UI.faint,
    },
    mainButton: {
      position: 'absolute',
      right: 20,
      bottom: Math.max(bottomInset, 10) + 86,
      width: 50,
      height: 50,
      borderRadius: 25,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: 'rgba(8, 12, 20, 0.94)',
      borderWidth: 1,
      borderColor: UI.borderStrong,
      shadowColor: UI.blue,
      shadowOpacity: 0.32,
      shadowRadius: 18,
      shadowOffset: { width: 0, height: 0 },
    },
  });
}
