import type { PropsWithChildren } from 'react';
import type { Session, User } from '@supabase/supabase-js';

import type { AuthResult } from './auth';

export type UserProfile = {
  id: string;
  email: string | null;
  onboarding_completed: boolean;
  [key: string]: unknown;
};

export type AuthContextValue = {
  user: User | null;
  session: Session | null;
  profile: UserProfile | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  signUp: (email: string, password: string) => Promise<AuthResult>;
  signIn: (email: string, password: string) => Promise<AuthResult>;
  signInWithApple: () => Promise<AuthResult>;
  signInWithGoogle: () => Promise<AuthResult>;
  signOut: () => Promise<AuthResult<null>>;
  deleteAccount: (userId: string) => Promise<AuthResult<null>>;
  refreshUser: () => Promise<AuthResult<{ user: User }>>;
};

export function AuthProvider(props: PropsWithChildren): JSX.Element;
export function useAuth(): AuthContextValue;
