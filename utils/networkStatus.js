import NetInfo from '@react-native-community/netinfo';
import { useEffect, useState } from 'react';

const DEFAULT_STATUS = {
  isOnline: true,
  isInternetReachable: null,
};

function normalizeNetInfo(state) {
  const isConnected = state?.isConnected !== false;
  const isReachable = state?.isInternetReachable;
  return {
    isOnline: Boolean(isConnected && isReachable !== false),
    isInternetReachable: typeof isReachable === 'boolean' ? isReachable : null,
  };
}

export function useNetworkStatus() {
  const [status, setStatus] = useState(DEFAULT_STATUS);

  useEffect(() => {
    let mounted = true;

    NetInfo.fetch()
      .then((state) => {
        if (mounted) {
          setStatus(normalizeNetInfo(state));
        }
      })
      .catch((error) => {
        if (__DEV__) {
          console.warn('[network] status fetch skipped:', error?.message ?? error);
        }
      });

    const unsubscribe = NetInfo.addEventListener((state) => {
      setStatus(normalizeNetInfo(state));
    });

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);

  return status;
}

export async function isOnline() {
  try {
    const state = await NetInfo.fetch();
    return normalizeNetInfo(state).isOnline;
  } catch (error) {
    if (__DEV__) {
      console.warn('[network] online check skipped:', error?.message ?? error);
    }
    return true;
  }
}

export function subscribeNetworkStatus(callback) {
  return NetInfo.addEventListener((state) => {
    callback(normalizeNetInfo(state));
  });
}
