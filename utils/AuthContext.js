import { useRouter, useSegments } from 'expo-router';
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

import {
  deleteAccount as deleteAccountFn,
  getCurrentUser,
  onAuthStateChange,
  signIn,
  signInWithApple,
  signInWithGoogle,
  signOut as signOutFn,
  signUp,
} from './auth';
import { identifyUser, resetAnalytics } from './analytics';
import { hasCompletedOnboarding } from './onboarding';
import { getPendingQuickCaptureDraft } from './quickCapture';
import { getPendingExternalIntake } from './intakeRouter';
import { ensureUserActivityRow, shouldShowReentry } from './reentry';
import { supabase } from './supabase';

const AuthContext = createContext(null);

function useProtectedRoute(user, isLoading) {
  const segments = useSegments();
  const router = useRouter();

  useEffect(() => {
    if (isLoading) {
      return;
    }

    const inOnboarding = segments[0] === '(onboarding)';
    const inReentry = segments[0] === 'reentry';
    const inQuickCapture = segments[0] === 'quick-capture';
    const inFlowState = segments[0] === 'flow-state';

    if (!user && !inOnboarding && !inQuickCapture) {
      router.replace('/(onboarding)');
      return;
    }

    if (user) {
      let cancelled = false;

      async function routeAuthenticatedUser() {
        try {
          const [onboardingComplete, showReentry, pendingQuickCaptureDraft] = await Promise.all([
            hasCompletedOnboarding(),
            shouldShowReentry(user.id),
            getPendingQuickCaptureDraft(),
          ]);
          const pendingExternalIntake = await getPendingExternalIntake().catch(() => null);

          if (cancelled) {
            return;
          }

          if (!onboardingComplete) {
            if (!inOnboarding) {
              router.replace('/(onboarding)');
            }
            return;
          }

          const shouldRouteExternalIntake = pendingExternalIntake && !pendingExternalIntake.handledAt;

          if (shouldRouteExternalIntake && pendingExternalIntake.route === 'brain_dump' && segments[0] !== 'brain-dump') {
            router.replace({
              pathname: '/brain-dump',
              params: {
                text: pendingExternalIntake.payload?.text ?? '',
                source: pendingExternalIntake.payload?.source ?? 'share',
                external: '1',
              },
            });
            return;
          }

          if (
            ((shouldRouteExternalIntake && pendingExternalIntake.route === 'quick_capture') ||
              (!pendingExternalIntake && pendingQuickCaptureDraft)) &&
            !inQuickCapture
          ) {
            router.replace('/quick-capture');
            return;
          }

          if (inQuickCapture || inFlowState) {
            return;
          }

          if (showReentry && !inReentry) {
            router.replace('/reentry');
            return;
          }

          if (!showReentry && inOnboarding) {
            router.replace('/(app)');
          }
        } catch (error) {
          if (__DEV__) {
            console.warn('[reentry] route check skipped:', error?.message ?? error);
          }

          if (!cancelled && inOnboarding) {
            router.replace('/(app)');
          }
        }
      }

      void routeAuthenticatedUser();

      return () => {
        cancelled = true;
      };
    }
  }, [user, segments, isLoading, router]);
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [session, setSession] = useState(null);
  const [profile, setProfile] = useState(null);
  const [isLoading, setIsLoading] = useState(true);

  const loadProfile = useCallback(async (userId) => {
    if (!userId) {
      setProfile(null);
      return;
    }

    try {
      await ensureUserActivityRow(userId);
    } catch (error) {
      if (__DEV__) {
        console.warn('[reentry] ensure user activity row skipped:', error?.message ?? error);
      }
    }

    const { data, error } = await supabase.from('users').select('*').eq('id', userId).maybeSingle();

    if (!error && data) {
      setProfile(data);
    }
  }, []);

  useEffect(() => {
    if (user && profile) {
      identifyUser(user, profile);
    }
  }, [user, profile]);

  useEffect(() => {
    let isMounted = true;

    async function bootstrap() {
      try {
        const { data } = await supabase.auth.getSession();

        if (!isMounted) {
          return;
        }

        setSession(data.session ?? null);
        setUser(data.session?.user ?? null);

        if (data.session?.user) {
          await loadProfile(data.session.user.id);
        }
      } catch (error) {
        if (__DEV__) {
          console.warn('[auth] bootstrap:', error?.message ?? error);
        }
        if (!isMounted) {
          return;
        }
        setSession(null);
        setUser(null);
      } finally {
        if (!isMounted) {
          return;
        }
        setIsLoading(false);
      }
    }

    void bootstrap();

    const unsubscribe = onAuthStateChange(async (nextUser, nextSession) => {
      if (!isMounted) {
        return;
      }

      setUser(nextUser);
      setSession(nextSession ?? null);

      if (nextUser) {
        await loadProfile(nextUser.id);
      } else {
        setProfile(null);
      }

      setIsLoading(false);
    });

    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, [loadProfile]);

  useProtectedRoute(user, isLoading);

  const refreshUser = useCallback(async () => {
    const result = await getCurrentUser();

    if (result.ok) {
      setUser(result.data.user);
      await loadProfile(result.data.user?.id);
    }

    return result;
  }, [loadProfile]);

  const signOut = useCallback(async () => {
    const result = await signOutFn();
    if (result.ok) {
      resetAnalytics();
    }
    return result;
  }, []);

  const value = useMemo(
    () => ({
      user,
      session,
      profile,
      isLoading,
      isAuthenticated: Boolean(user),
      signUp,
      signIn,
      signInWithApple,
      signInWithGoogle,
      signOut,
      deleteAccount: deleteAccountFn,
      refreshUser,
    }),
    [user, session, profile, isLoading, refreshUser, signOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);

  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }

  return context;
}
