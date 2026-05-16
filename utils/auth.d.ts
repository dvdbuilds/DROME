import type { Session, User } from '@supabase/supabase-js';

export type AuthResult<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; message: string };

export function signUp(
  email: string,
  password: string,
): Promise<AuthResult<{ session: Session | null; user: User | null }>>;

export function signIn(
  email: string,
  password: string,
): Promise<AuthResult<{ session: Session; user: User }>>;

export function signInWithApple(): Promise<AuthResult<{ session: Session; user: User }>>;
export function signInWithGoogle(): Promise<AuthResult<{ session: Session; user: User }>>;
export function signOut(): Promise<AuthResult<null>>;
export function getCurrentUser(): Promise<AuthResult<{ user: User }>>;
export function onAuthStateChange(
  callback: (user: User | null, session: Session | null) => void,
): () => void;
export function deleteAccount(userId: string): Promise<AuthResult<null>>;
