import NetInfo from '@react-native-community/netinfo';

import { getBreakdown } from '@/ai/breakdown';
import { trackEvent } from '@/utils/analytics';
import { getBehavioralProfile, getBehavioralProfileSummary } from '@/utils/behavioralProfile';
import { getTemplateSteps } from './templates';

export async function getBreakdownSteps(task, userProfile = null, options = {}) {
  const isPremium =
    userProfile?.subscription === 'premium' ||
    userProfile?.plan === 'premium' ||
    userProfile?.is_premium === true;

  try {
    const network = await NetInfo.fetch();
    let enhancedProfile = userProfile;
    if (isPremium) {
      const userId = options.userId ?? userProfile?.id ?? userProfile?.user_id ?? null;
      const behavioralProfile = userId ? await getBehavioralProfile(userId).catch(() => null) : null;
      const behavioralProfileSummary = getBehavioralProfileSummary(behavioralProfile);
      enhancedProfile = {
        ...(userProfile ?? {}),
        behavioral_profile_summary: behavioralProfileSummary,
        peak_hours: userProfile?.peak_hours ?? behavioralProfileSummary.peak_hours,
        category_skip_rates: userProfile?.category_skip_rates ?? behavioralProfileSummary.category_skip_rates,
        preferred_step_count: userProfile?.preferred_step_count ?? behavioralProfileSummary.preferred_step_count,
        momentum_avg: userProfile?.momentum_avg ?? behavioralProfileSummary.momentum_avg,
        best_notification_hour: userProfile?.best_notification_hour ?? behavioralProfileSummary.best_notification_hour,
      };
      trackEvent('behavioral_profile_used_for_breakdown', {
        has_enough_data: behavioralProfileSummary.has_enough_data,
        strongest_time_bucket: behavioralProfileSummary.strongest_time_bucket,
        has_best_notification_hour: behavioralProfileSummary.best_notification_hour != null,
      });
    }
    return getBreakdown(task, enhancedProfile, isPremium, Boolean(network.isConnected), options);
  } catch (error) {
    if (__DEV__) {
      console.warn('[breakdown] fallback to template:', error?.message ?? error);
    }
    return getTemplateSteps(task);
  }
}
