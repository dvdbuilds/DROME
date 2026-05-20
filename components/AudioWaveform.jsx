import { useEffect, useMemo, useRef } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';

const BAR_COUNT = 18;

function normalizeLevel(level) {
  if (typeof level !== 'number' || Number.isNaN(level)) {
    return null;
  }

  if (level <= 0 && level >= -160) {
    return Math.max(0.04, Math.min(1, (level + 58) / 48));
  }

  return Math.max(0.04, Math.min(1, level));
}

export default function AudioWaveform({ isRecording, level = null, levels = null }) {
  const phase = useRef(new Animated.Value(0)).current;
  const normalizedLevel = normalizeLevel(level);
  const normalizedLevels = Array.isArray(levels)
    ? levels.map((item) => normalizeLevel(item) ?? 0.04)
    : null;
  const hasRealLevels = normalizedLevels?.length > 0 || normalizedLevel !== null;

  useEffect(() => {
    if (!isRecording || hasRealLevels) {
      phase.stopAnimation();
      phase.setValue(0);
      return undefined;
    }

    const loop = Animated.loop(
      Animated.timing(phase, {
        toValue: 1,
        duration: 1100,
        easing: Easing.inOut(Easing.sin),
        useNativeDriver: false,
      }),
    );
    loop.start();

    return () => loop.stop();
  }, [hasRealLevels, isRecording, phase]);

  const bars = useMemo(
    () =>
      Array.from({ length: BAR_COUNT }).map((_, index) => ({
        id: index,
        base: 10 + ((index * 7) % 18),
        delay: index / BAR_COUNT,
      })),
    [],
  );

  return (
    <View style={styles.wrap}>
      <View style={styles.rail}>
        {bars.map((bar) => {
          const realLevel = normalizedLevels?.[bar.id % normalizedLevels.length] ?? normalizedLevel;
          const realHeight = realLevel === null ? null : 7 + realLevel * 58;
          const animatedHeight = phase.interpolate({
            inputRange: [0, 0.5, 1],
            outputRange: [
              bar.base,
              bar.base + 14 + (normalizedLevel ?? 0.35) * 18,
              bar.base + ((bar.id * 5) % 10),
            ],
          });

          return (
            <Animated.View
              key={bar.id}
              style={[
              styles.bar,
              {
                  opacity: isRecording
                    ? 0.22 + (realLevel ?? normalizedLevel ?? 0.18) * 0.5
                    : 0.18,
                  height: isRecording
                    ? realHeight ?? animatedHeight
                    : Math.max(6, bar.base * 0.45),
                },
              ]}
            />
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    width: '100%',
    alignItems: 'center',
  },
  rail: {
    width: '100%',
    minHeight: 86,
    borderRadius: 18,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    backgroundColor: 'rgba(4, 8, 14, 0.76)',
    borderWidth: 1,
    borderColor: 'rgba(244, 247, 255, 0.10)',
    overflow: 'hidden',
  },
  bar: {
    width: 4,
    borderRadius: 999,
    backgroundColor: '#75B8FF',
    shadowColor: '#4E8BFF',
    shadowOpacity: 0.52,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 0 },
  },
});
