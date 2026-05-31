import { useFocusEffect } from '@react-navigation/native';
import { useCallback, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import CoachMarkTour from '@/components/CoachMarkTour';
import { fonts } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useAuth } from '@/utils/AuthContext';
import {
  getBehavioralProfile,
  getBehavioralInsightCards,
  getBehavioralProfileSummary,
} from '@/utils/behavioralProfile';
import { getLocalBehavioralEvents } from '@/utils/behavioralEvents';
import { getRecentWorkSummary, restoreGlobalProgress } from '@/utils/globalProgress';
import { formatDuration, getFlowStateStats } from '@/utils/flowState';
import { trackEvent } from '@/utils/analytics';

function progressValue(value, suffix = '') {
  const number = Number(value ?? 0);
  return `${Math.round(number)}${suffix}`;
}

function hasProgressData(progress) {
  return Boolean(
    Number(progress?.consistent_days_30d ?? 0) > 0 ||
      Number(progress?.compounding_score ?? 100) > 100 ||
      Number(progress?.built_rhythm_count ?? 0) > 0 ||
      Number(progress?.locked_in_rhythm_count ?? 0) > 0,
  );
}

export default function InsightsScreen() {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const { user } = useAuth();
  const [globalProgress, setGlobalProgress] = useState(null);
  const [recentWork, setRecentWork] = useState(null);
  const [flowStateStats, setFlowStateStats] = useState(null);
  const [behavioralProfile, setBehavioralProfile] = useState(null);
  const [behavioralEvents, setBehavioralEvents] = useState([]);
  const [isLoading, setIsLoading] = useState(true);

  const loadInsights = useCallback(async () => {
    if (!user?.id) {
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    const [nextProgress, nextRecentWork, nextFlowStateStats, nextBehavioralProfile, nextBehavioralEvents] = await Promise.all([
      restoreGlobalProgress(user.id),
      getRecentWorkSummary(user.id),
      getFlowStateStats(user.id),
      getBehavioralProfile(user.id),
      getLocalBehavioralEvents(user.id).catch(() => []),
    ]);
    setGlobalProgress(nextProgress);
    setRecentWork(nextRecentWork);
    setFlowStateStats(nextFlowStateStats);
    setBehavioralProfile(nextBehavioralProfile);
    setBehavioralEvents(nextBehavioralEvents);
    setIsLoading(false);
    trackEvent('global_progress_viewed', {
      has_progress_data: hasProgressData(nextProgress),
    });
    trackEvent('flow_state_insights_viewed', {
      has_flow_state_data: Number(nextFlowStateStats?.flow_state_count_7d ?? 0) > 0,
    });
    const profileSummary = getBehavioralProfileSummary(nextBehavioralProfile);
    trackEvent('behavioral_profile_insight_shown', {
      has_enough_data: profileSummary.has_enough_data,
      strongest_time_bucket: profileSummary.strongest_time_bucket,
      has_best_notification_hour: profileSummary.best_notification_hour != null,
      insight_count: getBehavioralInsightCards({
        profile: nextBehavioralProfile,
        recentWork: nextRecentWork,
        events: nextBehavioralEvents,
      }).length,
    });
  }, [user?.id]);

  useFocusEffect(
    useCallback(() => {
      void loadInsights();
    }, [loadInsights]),
  );

  const progressCards = [
    {
      label: 'Consistency Rate',
      value: progressValue(globalProgress?.overall_consistency_rate_30d, '%'),
      copy: 'over the last 30 days',
    },
    {
      label: 'Compounding Score',
      value: progressValue(globalProgress?.compounding_score ?? 100),
      copy: 'Built from every time you showed up.',
    },
    {
      label: 'Personal Best',
      value: `${Number(globalProgress?.global_personal_best_days ?? 0)} days`,
      copy: 'Your best stretch so far.',
    },
    {
      label: 'Rhythms Built',
      value: String(Number(globalProgress?.built_rhythm_count ?? 0) + Number(globalProgress?.locked_in_rhythm_count ?? 0)),
      copy: 'Built or Locked In rhythms',
    },
  ];
  const hasFlowStateData = Number(flowStateStats?.flow_state_count_7d ?? 0) > 0;
  const behavioralSummary = getBehavioralProfileSummary(behavioralProfile);
  const behavioralInsightCards = getBehavioralInsightCards({
    profile: behavioralProfile,
    recentWork,
    events: behavioralEvents,
  });
  const flowStateCards = [
    {
      label: 'Flow States this week',
      value: String(Number(flowStateStats?.flow_state_count_7d ?? 0)),
      copy: `${Number(flowStateStats?.completed_flow_states_7d ?? 0)} completed planned lock-ins`,
    },
    {
      label: 'Minutes locked in',
      value: formatDuration(flowStateStats?.flow_state_minutes_7d),
      copy: 'over the last 7 days',
    },
    {
      label: 'Average Flow State',
      value: formatDuration(flowStateStats?.average_flow_state_minutes),
      copy: `${Number(flowStateStats?.completed_rounds_7d ?? 0)} flow blocks finished`,
    },
  ];

  return (
    <ScrollView
      style={[styles.root, { backgroundColor: colors.background }]}
      contentContainerStyle={[styles.content, { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 36 }]}
      showsVerticalScrollIndicator={false}>
      <Text style={[styles.label, { color: colors.textMuted }]}>Insights</Text>
      <Text style={[styles.title, { color: colors.text }]}>Insights</Text>
      <Text style={[styles.subtitle, { color: colors.textMuted }]}>Your execution, with less pressure.</Text>

      <CoachMarkTour
        tourKey="insights"
        steps={[
          {
            targetLabel: 'Global Progress',
            title: 'Proof of showing up.',
            body: 'See your execution progress across tasks, rhythms, and lock-ins.',
            placement: 'center',
          },
          {
            targetLabel: 'Flow State stats',
            title: 'Understand your lock-ins.',
            body: 'Track time locked in, completed Flow States, and consistency signals.',
            placement: 'bottom',
          },
        ]}
      />

      {isLoading ? (
        <ActivityIndicator color={colors.accent} />
      ) : hasProgressData(globalProgress) ? (
        <View style={styles.progressGrid}>
          {progressCards.map((card) => (
            <View key={card.label} style={[styles.progressCard, { borderColor: colors.border, backgroundColor: colors.surface }]}>
              <Text style={[styles.progressLabel, { color: colors.textMuted }]}>{card.label}</Text>
              <Text style={[styles.progressValue, { color: colors.text }]}>{card.value}</Text>
              <Text style={[styles.progressCopy, { color: colors.textMuted }]}>{card.copy}</Text>
            </View>
          ))}
        </View>
      ) : (
        <View style={[styles.card, { borderColor: colors.border, backgroundColor: colors.surface }]}>
          <Text style={[styles.bodyText, { color: colors.textMuted }]}>
            Start with one task or rhythm. DROME will build your progress from there.
          </Text>
        </View>
      )}

      <Text style={[styles.sectionTitle, { color: colors.text }]}>Motion insights</Text>
      <View style={styles.insightGrid}>
        {behavioralInsightCards.map((card) => (
          <View key={`${card.label}-${card.value}`} style={[styles.insightCard, { borderColor: colors.border, backgroundColor: colors.surface }]}>
            <Text style={[styles.progressLabel, { color: colors.textMuted }]}>{card.label}</Text>
            <Text style={[styles.insightValue, { color: colors.text }]}>{card.value}</Text>
            <Text style={[styles.progressCopy, { color: colors.textMuted }]}>{card.copy}</Text>
          </View>
        ))}
      </View>
      {!behavioralSummary.has_enough_data && behavioralInsightCards.some((card) => card.label !== 'Learning') ? (
        <View style={[styles.card, { borderColor: colors.border, backgroundColor: colors.surface }]}>
          <Text style={[styles.bodyText, { color: colors.textMuted }]}>
            DROME will learn your rhythm as you use it.
          </Text>
        </View>
      ) : null}

      <Text style={[styles.sectionTitle, { color: colors.text }]}>Recent work</Text>
      <View style={[styles.card, { borderColor: colors.border, backgroundColor: colors.surface }]}>
        <Text style={[styles.recentLine, { color: colors.text }]}>
          {Number(recentWork?.work_period_count ?? 0)} work periods this week
        </Text>
        <Text style={[styles.bodyText, { color: colors.textMuted }]}>
          {Number(recentWork?.task_completed_count ?? 0)} tasks completed
        </Text>
        <Text style={[styles.bodyText, { color: colors.textMuted }]}>
          {Number(recentWork?.rhythm_completed_count ?? 0)} rhythms completed
        </Text>
      </View>

      <Text style={[styles.sectionTitle, { color: colors.text }]}>Flow State</Text>
      {hasFlowStateData ? (
        <View style={styles.progressGrid}>
          {flowStateCards.map((card) => (
            <View key={card.label} style={[styles.progressCard, { borderColor: colors.border, backgroundColor: colors.surface }]}>
              <Text style={[styles.progressLabel, { color: colors.textMuted }]}>{card.label}</Text>
              <Text style={[styles.progressValue, { color: colors.text }]}>{card.value}</Text>
              <Text style={[styles.progressCopy, { color: colors.textMuted }]}>{card.copy}</Text>
            </View>
          ))}
        </View>
      ) : (
        <View style={[styles.card, { borderColor: colors.border, backgroundColor: colors.surface }]}>
          <Text style={[styles.bodyText, { color: colors.textMuted }]}>
            Start a Flow State to see your lock-in patterns.
          </Text>
        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { paddingHorizontal: 20 },
  label: { fontFamily: fonts.mono, fontSize: 10, letterSpacing: 1.2, textTransform: 'uppercase', marginBottom: 8 },
  title: { fontFamily: fonts.display, fontSize: 30 },
  subtitle: { fontFamily: fonts.mono, fontSize: 13, lineHeight: 19, marginTop: 8, marginBottom: 20 },
  sectionTitle: { fontFamily: fonts.display, fontSize: 21, marginTop: 10, marginBottom: 10 },
  progressGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginBottom: 14,
  },
  insightGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginBottom: 10,
  },
  insightCard: {
    width: '48%',
    minHeight: 118,
    borderRadius: 18,
    borderWidth: 1,
    padding: 13,
  },
  insightValue: {
    fontFamily: fonts.display,
    fontSize: 24,
    marginTop: 10,
    marginBottom: 6,
  },
  progressCard: {
    width: '48%',
    minHeight: 126,
    borderRadius: 18,
    borderWidth: 1,
    padding: 13,
  },
  progressLabel: {
    fontFamily: fonts.monoMedium,
    fontSize: 9,
    fontWeight: '600',
    letterSpacing: 0.5,
    textTransform: 'uppercase',
  },
  progressValue: {
    fontFamily: fonts.display,
    fontSize: 30,
    marginTop: 10,
    marginBottom: 6,
  },
  progressCopy: {
    fontFamily: fonts.mono,
    fontSize: 11,
    lineHeight: 16,
  },
  card: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 15,
    marginBottom: 12,
  },
  bodyText: {
    fontFamily: fonts.mono,
    fontSize: 13,
    lineHeight: 19,
  },
  recentLine: {
    fontFamily: fonts.display,
    fontSize: 21,
    marginBottom: 8,
  },
});
