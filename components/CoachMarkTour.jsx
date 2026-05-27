import { Feather } from '@expo/vector-icons';
import { useEffect, useRef, useState } from 'react';
import {
  Animated,
  Dimensions,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { fonts } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { hasSeenTip, markTipSeen, trackTipViewed } from '@/utils/firstUseTips';

const SCREEN_PADDING = 22;
const CARD_WIDTH = 330;

function cardTopForPlacement(placement) {
  const { height } = Dimensions.get('window');
  if (placement === 'top') return Math.max(60, height * 0.16);
  if (placement === 'bottom') return Math.max(90, height - 330);
  return Math.max(90, height * 0.32);
}

export default function CoachMarkTour({ tourKey, steps = [], onComplete }) {
  const { colors } = useTheme();
  const [visible, setVisible] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);
  const viewedRef = useRef(false);
  const opacity = useRef(new Animated.Value(0)).current;
  const progress = useRef(new Animated.Value(0)).current;

  const step = steps[stepIndex] ?? null;
  const isFirst = stepIndex === 0;
  const isLast = stepIndex === steps.length - 1;

  useEffect(() => {
    let mounted = true;

    async function loadTour() {
      const seen = await hasSeenTip(tourKey);
      if (!mounted) return;
      const shouldShow = !seen && steps.length > 0;
      setVisible(shouldShow);
      if (shouldShow && !viewedRef.current) {
        viewedRef.current = true;
        trackTipViewed(tourKey);
      }
    }

    void loadTour();
    return () => {
      mounted = false;
    };
  }, [steps.length, tourKey]);

  useEffect(() => {
    if (!visible) return;

    opacity.setValue(0);
    progress.setValue(0);
    Animated.parallel([
      Animated.timing(opacity, {
        toValue: 1,
        duration: 200,
        useNativeDriver: true,
      }),
      Animated.spring(progress, {
        toValue: 1,
        damping: 18,
        stiffness: 160,
        mass: 0.8,
        useNativeDriver: true,
      }),
    ]).start();
  }, [opacity, progress, stepIndex, visible]);

  async function completeTour() {
    await markTipSeen(tourKey);
    setVisible(false);
    onComplete?.();
  }

  function goNext() {
    if (isLast) {
      void completeTour();
      return;
    }
    setStepIndex((index) => Math.min(index + 1, steps.length - 1));
  }

  function goBack() {
    setStepIndex((index) => Math.max(index - 1, 0));
  }

  if (!visible || !step) {
    return null;
  }

  const { width } = Dimensions.get('window');
  const cardWidth = Math.min(CARD_WIDTH, width - SCREEN_PADDING * 2);
  const translateY = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [14, 0],
  });
  const scale = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0.98, 1],
  });

  return (
    <Modal visible transparent animationType="none" statusBarTranslucent onRequestClose={completeTour}>
      <View style={styles.root}>
        <Animated.View style={[styles.backdrop, { opacity }]} />
        <Animated.View
          pointerEvents="none"
          style={[
            styles.pointerGlow,
            {
              opacity,
              borderColor: colors.accent,
              top: step.placement === 'bottom' ? 110 : cardTopForPlacement(step.placement) - 72,
            },
          ]}>
          <Feather
            name={step.placement === 'top' ? 'arrow-up' : step.placement === 'bottom' ? 'arrow-down' : 'target'}
            size={18}
            color={colors.accent}
          />
        </Animated.View>

        <Animated.View
          style={[
            styles.card,
            {
              backgroundColor: colors.surface,
              borderColor: colors.border,
              left: (width - cardWidth) / 2,
              top: cardTopForPlacement(step.placement),
              width: cardWidth,
              opacity,
              transform: [{ translateY }, { scale }],
            },
          ]}>
          <View style={styles.headerRow}>
            <Text style={[styles.kicker, { color: colors.textMuted }]}>Quick guide</Text>
            <Text style={[styles.counter, { color: colors.textMuted }]}>
              {stepIndex + 1} / {steps.length}
            </Text>
          </View>

          {step.targetLabel ? (
            <View style={[styles.targetPill, { borderColor: colors.border }]}>
              <Feather name="crosshair" size={12} color={colors.accent} />
              <Text style={[styles.targetText, { color: colors.textMuted }]}>
                Looking at: {step.targetLabel}
              </Text>
            </View>
          ) : null}

          <Text style={[styles.title, { color: colors.text }]}>{step.title}</Text>
          <Text style={[styles.body, { color: colors.textMuted }]}>{step.body}</Text>

          <View style={styles.actions}>
            <Pressable accessibilityRole="button" style={styles.textButton} onPress={completeTour}>
              <Text style={[styles.textButtonLabel, { color: colors.textMuted }]}>Skip</Text>
            </Pressable>
            <View style={styles.rightActions}>
              <Pressable
                accessibilityRole="button"
                disabled={isFirst}
                style={[
                  styles.secondaryButton,
                  { borderColor: colors.border, opacity: isFirst ? 0.4 : 1 },
                ]}
                onPress={goBack}>
                <Text style={[styles.secondaryButtonText, { color: colors.text }]}>Back</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                style={[styles.primaryButton, { backgroundColor: colors.text }]}
                onPress={goNext}>
                <Text style={[styles.primaryButtonText, { color: colors.background }]}>
                  {isLast ? 'Done' : 'Next'}
                </Text>
              </Pressable>
            </View>
          </View>
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 1000,
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0, 0, 0, 0.80)',
  },
  pointerGlow: {
    alignItems: 'center',
    alignSelf: 'center',
    borderRadius: 999,
    borderWidth: 1,
    height: 44,
    justifyContent: 'center',
    position: 'absolute',
    shadowColor: '#86B7FF',
    shadowOpacity: 0.35,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 0 },
    width: 44,
  },
  card: {
    borderRadius: 22,
    borderWidth: 1,
    padding: 16,
    position: 'absolute',
    shadowColor: '#000',
    shadowOpacity: 0.38,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 14 },
    elevation: 18,
  },
  headerRow: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  kicker: {
    fontFamily: fonts.monoMedium,
    fontSize: 10,
    fontWeight: '600',
    letterSpacing: 1,
    textTransform: 'uppercase',
  },
  counter: {
    fontFamily: fonts.monoMedium,
    fontSize: 11,
    fontWeight: '600',
  },
  targetPill: {
    alignItems: 'center',
    alignSelf: 'flex-start',
    borderRadius: 999,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 7,
    marginBottom: 14,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  targetText: {
    fontFamily: fonts.monoMedium,
    fontSize: 11,
    fontWeight: '600',
  },
  title: {
    fontFamily: fonts.display,
    fontSize: 23,
    marginBottom: 8,
  },
  body: {
    fontFamily: fonts.mono,
    fontSize: 13,
    lineHeight: 20,
  },
  actions: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 18,
  },
  rightActions: {
    flexDirection: 'row',
    gap: 8,
  },
  textButton: {
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: 2,
  },
  textButtonLabel: {
    fontFamily: fonts.monoMedium,
    fontSize: 12,
    fontWeight: '600',
  },
  secondaryButton: {
    alignItems: 'center',
    borderRadius: 999,
    borderWidth: 1,
    justifyContent: 'center',
    minHeight: 40,
    paddingHorizontal: 14,
  },
  secondaryButtonText: {
    fontFamily: fonts.monoMedium,
    fontSize: 12,
    fontWeight: '600',
  },
  primaryButton: {
    alignItems: 'center',
    borderRadius: 999,
    justifyContent: 'center',
    minHeight: 40,
    paddingHorizontal: 16,
  },
  primaryButtonText: {
    fontFamily: fonts.monoMedium,
    fontSize: 12,
    fontWeight: '600',
  },
});
