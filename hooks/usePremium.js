import { useCallback, useEffect, useState } from 'react';

import { useAuth } from '@/utils/AuthContext';
import {
  getPremiumStatus,
  initRevenueCat,
  refreshPremiumStatus as refreshPremiumStatusFn,
} from '@/utils/subscription';

export function usePremium() {
  const { user } = useAuth();
  const [premium, setPremium] = useState(false);
  const [premiumSource, setPremiumSource] = useState('none');
  const [loading, setLoading] = useState(true);

  const refreshPremiumStatus = useCallback(async () => {
    setLoading(true);
    try {
      const result = await refreshPremiumStatusFn(user?.id);
      setPremium(Boolean(result.isPremium));
      setPremiumSource(result.premiumSource ?? 'none');
      return result;
    } finally {
      setLoading(false);
    }
  }, [user?.id]);

  useEffect(() => {
    let cancelled = false;

    async function loadPremiumStatus() {
      setLoading(true);
      try {
        if (user?.id) {
          await initRevenueCat(user.id);
        }

        const result = await getPremiumStatus(user?.id);
        if (!cancelled) {
          setPremium(Boolean(result.isPremium));
          setPremiumSource(result.premiumSource ?? 'none');
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    void loadPremiumStatus();

    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  return {
    isPremium: premium,
    premiumSource,
    loading,
    refreshPremiumStatus,
  };
}

export default usePremium;
