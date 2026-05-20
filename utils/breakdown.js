import NetInfo from '@react-native-community/netinfo';

import { getBreakdown } from '@/ai/breakdown';
import { getTemplateSteps } from './templates';

export async function getBreakdownSteps(task, userProfile = null, options = {}) {
  const isPremium =
    userProfile?.subscription === 'premium' ||
    userProfile?.plan === 'premium' ||
    userProfile?.is_premium === true;

  try {
    const network = await NetInfo.fetch();
    return getBreakdown(task, userProfile, isPremium, Boolean(network.isConnected), options);
  } catch (error) {
    if (__DEV__) {
      console.warn('[breakdown] fallback to template:', error?.message ?? error);
    }
    return getTemplateSteps(task);
  }
}
