import { useRouter, useSegments } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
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

    if (!user && !inOnboarding) {
      router.replace('/(onboarding)');
      return;
    }

    if (user && inOnboarding) {
      router.replace('/(app)');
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

    const { data, error } = await supabase.from('users').select('*').eq('id', userId).maybeSingle();

    if (!error && data) {
      setProfile(data);
    }
  }, []);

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
      void SplashScreen.hideAsync();
    });

    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, [loadProfile]);

  useEffect(() => {
    if (!isLoading) {
      void SplashScreen.hideAsync();
    }
  }, [isLoading]);

  useProtectedRoute(user, isLoading);

  const refreshUser = useCallback(async () => {
    const result = await getCurrentUser();

    if (result.ok) {
      setUser(result.data.user);
      await loadProfile(result.data.user?.id);
    }

    return result;
  }, [loadProfile]);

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
      signOut: signOutFn,
      deleteAccount: deleteAccountFn,
      refreshUser,
    }),
    [user, session, profile, isLoading, refreshUser],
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
