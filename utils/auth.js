import * as Linking from 'expo-linking';
import * as WebBrowser from 'expo-web-browser';
import { Platform } from 'react-native';

import { ensureUserActivityRow } from './reentry';
import { supabase } from './supabase';

WebBrowser.maybeCompleteAuthSession();

const OAUTH_REDIRECT_TO = 'drome://auth/callback';

const USER_MESSAGES = {
  default: 'Something went wrong. Please try again.',
  invalidCredentials: 'Email or password is incorrect.',
  emailInUse: 'An account with this email already exists.',
  weakPassword: 'Please choose a stronger password.',
  emailNotConfirmed: 'Please confirm your email before signing in.',
  sessionExpired: 'Your sign-in has expired. Please sign in again.',
  oauthCancelled: 'Sign in was cancelled.',
  oauthFailed: 'Sign in could not be completed. Please try again.',
  notAuthenticated: 'You are not signed in.',
  accountDeleteFailed: 'We could not delete your account. Please try again or contact support.',
  unauthorized: 'You do not have permission to perform this action.',
};

function logAuthError(scope, error) {
  if (__DEV__) {
    console.warn(`[auth:${scope}]`, error?.message ?? error);
  }
}

function mapAuthError(error) {
  const message = error?.message?.toLowerCase() ?? '';
  const code = error?.code?.toLowerCase() ?? '';

  if (message.includes('invalid login credentials') || code === 'invalid_credentials') {
    return USER_MESSAGES.invalidCredentials;
  }
  if (message.includes('user already registered') || code === 'user_already_exists') {
    return USER_MESSAGES.emailInUse;
  }
  if (message.includes('password') && message.includes('weak')) {
    return USER_MESSAGES.weakPassword;
  }
  if (message.includes('email not confirmed')) {
    return USER_MESSAGES.emailNotConfirmed;
  }
  if (message.includes('session') && message.includes('expired')) {
    return USER_MESSAGES.sessionExpired;
  }

  return USER_MESSAGES.default;
}

function success(data = null) {
  return { ok: true, data };
}

function failure(scope, error, message) {
  logAuthError(scope, error);
  return { ok: false, message: message ?? mapAuthError(error) };
}

function safeMetadata(input) {
  return JSON.parse(
    JSON.stringify(input ?? {}, (_key, value) => {
      if (typeof value === 'string') {
        return value.slice(0, 160);
      }
      return value;
    }),
  );
}

export async function detectSuspiciousLogin(userId, loginData = {}) {
  if (!userId) {
    return;
  }

  try {
    const deviceId = loginData.deviceId ?? `${Platform.OS}:${Platform.Version ?? 'unknown'}`;
    const metadata = safeMetadata({
      method: loginData.method ?? 'unknown',
      provider: loginData.provider ?? null,
      device_id: deviceId,
      platform: Platform.OS,
      app_context: 'mobile',
      failed_login_count:
        typeof loginData.failedLoginCount === 'number' ? loginData.failedLoginCount : undefined,
    });

    const { data: matchingDevice, error: selectError } = await supabase
      .from('security_log')
      .select('id')
      .eq('user_id', userId)
      .in('event_type', ['login_observed', 'new_device_login'])
      .contains('metadata', { device_id: deviceId })
      .limit(1);

    if (selectError && !['PGRST205', '42P01'].includes(selectError.code)) {
      throw selectError;
    }

    const isNewDevice = !matchingDevice?.length;
    const failedLoginCount = metadata.failed_login_count ?? 0;
    const eventType =
      failedLoginCount >= 5
        ? 'unusual_login_metadata'
        : isNewDevice
          ? 'new_device_login'
          : 'login_observed';

    const { error: insertError } = await supabase.from('security_log').insert({
      user_id: userId,
      event_type: eventType,
      metadata,
    });

    if (insertError && !['PGRST205', '42P01'].includes(insertError.code)) {
      throw insertError;
    }
  } catch (error) {
    if (__DEV__) {
      console.warn('[auth:security_log]', error?.message ?? error);
    }
  }
}

function getOAuthParams(url) {
  const parsed = Linking.parse(url);
  const params = { ...(parsed.queryParams ?? {}) };

  const hash = url.includes('#') ? url.split('#')[1] : '';
  if (hash) {
    const hashParams = new URLSearchParams(hash);
    hashParams.forEach((value, key) => {
      params[key] = value;
    });
  }

  return params;
}

async function createSessionFromUrl(url) {
  const queryParams = getOAuthParams(url);

  if (queryParams?.error) {
    throw new Error(String(queryParams.error));
  }

  const code = queryParams?.code;
  if (typeof code === 'string' && code.length > 0) {
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);

    if (error) {
      throw error;
    }

    return data.session;
  }

  const access_token = queryParams?.access_token;
  const refresh_token = queryParams?.refresh_token;

  if (!access_token || typeof access_token !== 'string') {
    return null;
  }

  const { data, error } = await supabase.auth.setSession({
    access_token,
    refresh_token: typeof refresh_token === 'string' ? refresh_token : '',
  });

  if (error) {
    throw error;
  }

  return data.session;
}

async function signInWithOAuthProvider(provider) {
  try {
    const redirectTo = OAUTH_REDIRECT_TO;

    const { data, error } = await supabase.auth.signInWithOAuth({
      provider,
      options: {
        redirectTo,
        skipBrowserRedirect: true,
      },
    });

    if (error) {
      return failure(`oauth:${provider}`, error, USER_MESSAGES.oauthFailed);
    }

    if (!data?.url) {
      return failure(`oauth:${provider}`, null, USER_MESSAGES.oauthFailed);
    }

    const result = await WebBrowser.openAuthSessionAsync(data.url, redirectTo);

    if (result.type === 'cancel' || result.type === 'dismiss') {
      return failure(`oauth:${provider}`, null, USER_MESSAGES.oauthCancelled);
    }

    if (result.type !== 'success') {
      return failure(`oauth:${provider}`, null, USER_MESSAGES.oauthFailed);
    }

    const session = await createSessionFromUrl(result.url);

    if (!session) {
      return failure(`oauth:${provider}`, null, USER_MESSAGES.oauthFailed);
    }

    await ensureUserActivityRow(session.user);
    void detectSuspiciousLogin(session.user.id, { method: 'oauth', provider });

    return success({ session, user: session.user });
  } catch (error) {
    return failure(`oauth:${provider}`, error, USER_MESSAGES.oauthFailed);
  }
}

/**
 * Deletes user-owned rows in dependency order before removing the auth user.
 * Order: behavioral_events → sessions → tasks → rhythms → behavioral_profiles
 * → classification_corrections → breakdown_cache → integrations → users
 */
async function deleteUserRows(userId) {
  const tables = [
    { table: 'behavioral_events', column: 'user_id' },
    { table: 'sessions', column: 'user_id' },
    { table: 'tasks', column: 'user_id' },
    { table: 'rhythms', column: 'user_id' },
    { table: 'behavioral_profiles', column: 'user_id' },
    { table: 'classification_corrections', column: 'user_id' },
  ];

  for (const { table, column } of tables) {
    const { error } = await supabase.from(table).delete().eq(column, userId);
    if (error) {
      throw error;
    }
  }

  const { error: cacheError } = await supabase
    .from('breakdown_cache')
    .delete()
    .eq('generated_by', userId);

  if (cacheError) {
    throw cacheError;
  }

  const { error: integrationsError } = await supabase
    .from('integrations')
    .delete()
    .eq('user_id', userId);

  if (integrationsError && integrationsError.code !== 'PGRST205') {
    throw integrationsError;
  }

  const { error: usersError } = await supabase.from('users').delete().eq('id', userId);

  if (usersError) {
    throw usersError;
  }
}

export async function signUp(email, password) {
  try {
    const { data, error } = await supabase.auth.signUp({ email, password });

    if (error) {
      return failure('signUp', error);
    }

    if (data.session?.user) {
      await ensureUserActivityRow(data.session.user);
      void detectSuspiciousLogin(data.session.user.id, { method: 'signup' });
    }

    return success({ session: data.session, user: data.user });
  } catch (error) {
    return failure('signUp', error);
  }
}

export async function signIn(email, password) {
  try {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });

    if (error) {
      return failure('signIn', error);
    }

    if (data.user) {
      await ensureUserActivityRow(data.user);
      void detectSuspiciousLogin(data.user.id, { method: 'password' });
    }

    return success({ session: data.session, user: data.user });
  } catch (error) {
    return failure('signIn', error);
  }
}

export async function signInWithApple() {
  return signInWithOAuthProvider('apple');
}

export async function signInWithGoogle() {
  return signInWithOAuthProvider('google');
}

export async function signOut() {
  try {
    const { error } = await supabase.auth.signOut();

    if (error) {
      return failure('signOut', error);
    }

    return success();
  } catch (error) {
    return failure('signOut', error);
  }
}

export async function getCurrentUser() {
  try {
    const { data, error } = await supabase.auth.getUser();

    if (error) {
      return failure('getCurrentUser', error, USER_MESSAGES.sessionExpired);
    }

    return success({ user: data.user });
  } catch (error) {
    return failure('getCurrentUser', error);
  }
}

export function onAuthStateChange(callback) {
  const {
    data: { subscription },
  } = supabase.auth.onAuthStateChange((_event, session) => {
    callback(session?.user ?? null, session);
  });

  return () => subscription.unsubscribe();
}

export async function deleteAccount(userId) {
  try {
    const current = await getCurrentUser();

    if (!current.ok || !current.data?.user) {
      return failure('deleteAccount', null, USER_MESSAGES.notAuthenticated);
    }

    if (current.data.user.id !== userId) {
      return failure('deleteAccount', null, USER_MESSAGES.unauthorized);
    }

    await deleteUserRows(userId);

    const { error: rpcError } = await supabase.rpc('delete_auth_user');

    if (rpcError) {
      throw rpcError;
    }

    await supabase.auth.signOut();

    return success();
  } catch (error) {
    return failure('deleteAccount', error, USER_MESSAGES.accountDeleteFailed);
  }
}
