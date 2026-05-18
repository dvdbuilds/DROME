import { useCallback, useEffect, useState } from 'react';

import { useAuth } from '@/utils/AuthContext';
import {
  initRevenueCat,
  isPremium as checkIsPremium,
  refreshPremiumStatus as refreshPremiumStatusFn,
} from '@/utils/subscription';

export function usePremium() {
  const { user } = useAuth();
  const [premium, setPremium] = useState(false);
  const [loading, setLoading] = useState(true);

  const refreshPremiumStatus = useCallback(async () => {
    setLoading(true);
    try {
      const result = await refreshPremiumStatusFn(user?.id);
      setPremium(Boolean(result.isPremium));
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

        const nextIsPremium = await checkIsPremium();
        if (!cancelled) {
          setPremium(nextIsPremium);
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
    loading,
    refreshPremiumStatus,
  };
}

export default usePremium;
