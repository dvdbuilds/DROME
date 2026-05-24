import { Feather } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useFonts } from 'expo-font';
import {
  DMMono_400Regular,
  DMMono_500Medium,
} from '@expo-google-fonts/dm-mono';
import { Syne_700Bold, Syne_800ExtraBold } from '@expo-google-fonts/syne';
import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAuth } from '@/utils/AuthContext';

const UI = {
  bg: '#030508',
  panel: 'rgba(18, 23, 33, 0.78)',
  panelSoft: 'rgba(255, 255, 255, 0.045)',
  border: 'rgba(255, 255, 255, 0.10)',
  borderBlue: 'rgba(78, 139, 255, 0.45)',
  text: '#F4F7FF',
  muted: 'rgba(244, 247, 255, 0.56)',
  faint: 'rgba(244, 247, 255, 0.36)',
  blue: '#4E8BFF',
  cta: '#EDF4FF',
};

const TYPE = {
  sans: Platform.select({ ios: 'System', android: 'sans-serif', default: 'Arial' }),
  medium: Platform.select({ ios: 'System', android: 'sans-serif-medium', default: 'Arial' }),
};

type AuthMode = 'login' | 'signup';

export default function OnboardingIndex() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const {
    user,
    isLoading: authLoading,
    signIn,
    signUp,
    signInWithGoogle,
  } = useAuth();

  const [mode, setMode] = useState<AuthMode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [socialBusy, setSocialBusy] = useState<string | null>(null);

  const [fontsLoaded] = useFonts({
    Syne_700Bold,
    Syne_800ExtraBold,
    DMMono_400Regular,
    DMMono_500Medium,
  });

  useEffect(() => {
    if (__DEV__) console.log('[auth] current authenticated user:', user);
  }, [user]);

  useEffect(() => {
    if (!authLoading && user) {
      router.replace('/(app)' as never);
    }
  }, [authLoading, router, user]);

  const stylesThemed = useMemo(
    () =>
      StyleSheet.create({
        root: {
          flex: 1,
          backgroundColor: UI.bg,
        },
        centered: {
          flex: 1,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: UI.bg,
        },
        scroll: {
          flexGrow: 1,
          paddingTop: insets.top + 36,
          paddingBottom: Math.max(insets.bottom, 18) + 28,
          paddingHorizontal: 22,
          justifyContent: 'center',
        },
        wordmark: {
          fontFamily: TYPE.sans,
          fontSize: 14,
          fontWeight: '700',
          letterSpacing: 3.2,
          color: UI.text,
          marginBottom: 34,
        },
        heading: {
          fontFamily: TYPE.sans,
          fontSize: 30,
          lineHeight: 36,
          fontWeight: '400',
          color: UI.text,
          marginBottom: 8,
        },
        copy: {
          fontFamily: TYPE.sans,
          fontSize: 12,
          lineHeight: 18,
          color: UI.muted,
          marginBottom: 24,
        },
        card: {
          borderRadius: 22,
          padding: 16,
          backgroundColor: UI.panel,
          borderWidth: 1,
          borderColor: UI.border,
          shadowColor: '#000000',
          shadowOpacity: 0.45,
          shadowRadius: 24,
          shadowOffset: { width: 0, height: 16 },
        },
        toggle: {
          flexDirection: 'row',
          padding: 4,
          borderRadius: 14,
          backgroundColor: 'rgba(255, 255, 255, 0.045)',
          marginBottom: 16,
        },
        toggleItem: {
          flex: 1,
          height: 38,
          borderRadius: 11,
          alignItems: 'center',
          justifyContent: 'center',
        },
        toggleActive: {
          backgroundColor: 'rgba(78, 139, 255, 0.34)',
          borderWidth: 1,
          borderColor: UI.borderBlue,
          shadowColor: UI.blue,
          shadowOpacity: 0.3,
          shadowRadius: 12,
          shadowOffset: { width: 0, height: 0 },
        },
        toggleText: {
          fontFamily: TYPE.sans,
          fontSize: 12,
          color: UI.muted,
        },
        toggleTextActive: {
          color: UI.text,
          fontWeight: '500',
        },
        input: {
          height: 52,
          borderRadius: 14,
          paddingHorizontal: 14,
          marginBottom: 12,
          backgroundColor: 'rgba(255, 255, 255, 0.045)',
          borderWidth: 1,
          borderColor: UI.border,
          fontFamily: TYPE.sans,
          fontSize: 15,
          color: UI.text,
        },
        passwordRow: {
          height: 52,
          borderRadius: 14,
          marginBottom: 12,
          backgroundColor: 'rgba(255, 255, 255, 0.045)',
          borderWidth: 1,
          borderColor: UI.border,
          flexDirection: 'row',
          alignItems: 'center',
        },
        passwordInput: {
          flex: 1,
          height: '100%',
          paddingLeft: 14,
          paddingRight: 8,
          fontFamily: TYPE.sans,
          fontSize: 15,
          color: UI.text,
        },
        passwordToggle: {
          width: 50,
          height: '100%',
          alignItems: 'center',
          justifyContent: 'center',
        },
        banner: {
          paddingHorizontal: 12,
          paddingVertical: 10,
          borderRadius: 12,
          marginBottom: 12,
          backgroundColor: 'rgba(78, 139, 255, 0.10)',
          borderWidth: 1,
          borderColor: 'rgba(78, 139, 255, 0.20)',
          fontFamily: TYPE.sans,
          fontSize: 11,
          lineHeight: 16,
          color: UI.muted,
        },
        primary: {
          height: 54,
          borderRadius: 27,
          alignItems: 'center',
          justifyContent: 'center',
          marginTop: 6,
          backgroundColor: UI.cta,
        },
        primaryDisabled: {
          opacity: 0.56,
        },
        primaryText: {
          fontFamily: TYPE.medium,
          fontSize: 13,
          fontWeight: '600',
          color: '#07111E',
        },
        divider: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
          marginVertical: 20,
        },
        line: {
          flex: 1,
          height: 1,
          backgroundColor: UI.border,
        },
        dividerText: {
          fontFamily: TYPE.sans,
          fontSize: 10,
          color: UI.faint,
        },
        social: {
          height: 48,
          borderRadius: 15,
          paddingHorizontal: 14,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 8,
          marginBottom: 10,
          backgroundColor: UI.panelSoft,
          borderWidth: 1,
          borderColor: UI.border,
        },
        socialDisabled: {
          opacity: 0.52,
        },
        socialText: {
          fontFamily: TYPE.sans,
          fontSize: 12,
          color: UI.text,
        },
        footnote: {
          marginTop: 18,
          textAlign: 'center',
          fontFamily: TYPE.sans,
          fontSize: 10,
          lineHeight: 15,
          color: UI.faint,
        },
      }),
    [insets],
  );

  async function onSubmit() {
    const trimmedEmail = email.trim();
    setMessage(null);

    if (!trimmedEmail || !password) {
      setMessage('Enter email and password.');
      return;
    }

    if (mode === 'signup' && password.length < 8) {
      setMessage('Use at least 8 characters for password.');
      return;
    }

    setBusy(true);

    const result =
      mode === 'login'
        ? await signIn(trimmedEmail, password)
        : await signUp(trimmedEmail, password);

    setBusy(false);

    if (!result.ok) {
      if (__DEV__) console.log(`[auth] ${mode} error:`, result.message);
      setMessage(result.message);
      return;
    }

    if (__DEV__) console.log(`[auth] successful ${mode}:`, result.data);

    const data = result.data as { session?: unknown; user?: unknown } | null;
    if (mode === 'signup' && !data?.session && data?.user) {
      setMessage('Check your email to confirm your account, then log in.');
      return;
    }

    router.replace('/(app)' as never);
  }

  async function onSocial(provider: 'google') {
    setMessage(null);
    setSocialBusy(provider);

    const result = await signInWithGoogle();

    setSocialBusy(null);

    if (!result.ok) {
      if (__DEV__) console.log(`[auth] ${provider} error:`, result.message);
      setMessage(result.message || 'Social login coming soon.');
      return;
    }

    if (__DEV__) console.log(`[auth] successful ${provider} login:`, result.data);
    router.replace('/(app)' as never);
  }

  function onAppleComingSoon() {
    setMessage('Apple login coming soon.');
  }

  if (!fontsLoaded || authLoading) {
    return (
      <View style={stylesThemed.centered}>
        <ActivityIndicator color={UI.blue} size="large" />
      </View>
    );
  }

  const isSubmitDisabled = busy || socialBusy !== null;

  return (
    <KeyboardAvoidingView
      style={stylesThemed.root}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        contentContainerStyle={stylesThemed.scroll}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}>
        <Text style={stylesThemed.wordmark}>DROME</Text>
        <Text style={stylesThemed.heading}>
          {mode === 'login' ? 'Welcome back.' : 'Create your account.'}
        </Text>
        <Text style={stylesThemed.copy}>
          {mode === 'login'
            ? 'Log in to continue your focus queue.'
            : 'Start with a quiet place for what matters.'}
        </Text>

        <View style={stylesThemed.card}>
          <View style={stylesThemed.toggle}>
            {(['login', 'signup'] as AuthMode[]).map((item) => {
              const active = mode === item;
              return (
                <Pressable
                  key={item}
                  style={[stylesThemed.toggleItem, active && stylesThemed.toggleActive]}
                  onPress={() => {
                    setMode(item);
                    setMessage(null);
                  }}
                  disabled={isSubmitDisabled}>
                  <Text style={[stylesThemed.toggleText, active && stylesThemed.toggleTextActive]}>
                    {item === 'login' ? 'Log in' : 'Create account'}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {message ? <Text style={stylesThemed.banner}>{message}</Text> : null}

          <TextInput
            value={email}
            onChangeText={setEmail}
            placeholder="Email"
            placeholderTextColor="rgba(244, 247, 255, 0.32)"
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            editable={!isSubmitDisabled}
            style={stylesThemed.input}
          />
          <View style={stylesThemed.passwordRow}>
            <TextInput
              value={password}
              onChangeText={setPassword}
              placeholder="Password"
              placeholderTextColor="rgba(244, 247, 255, 0.32)"
              secureTextEntry={!showPassword}
              editable={!isSubmitDisabled}
              autoCapitalize="none"
              autoCorrect={false}
              textContentType={mode === 'login' ? 'password' : 'newPassword'}
              style={stylesThemed.passwordInput}
            />
            <Pressable
              style={stylesThemed.passwordToggle}
              onPress={() => setShowPassword((current) => !current)}
              disabled={isSubmitDisabled}
              accessibilityRole="button"
              accessibilityLabel={showPassword ? 'Hide password' : 'Show password'}>
              <Feather name={showPassword ? 'eye-off' : 'eye'} size={18} color={UI.muted} />
            </Pressable>
          </View>

          <Pressable
            onPress={onSubmit}
            disabled={isSubmitDisabled}
            style={[stylesThemed.primary, isSubmitDisabled && stylesThemed.primaryDisabled]}>
            {busy ? (
              <ActivityIndicator color="#07111E" />
            ) : (
              <Text style={stylesThemed.primaryText}>
                {mode === 'login' ? 'Log in' : 'Create account'}
              </Text>
            )}
          </Pressable>

          <View style={stylesThemed.divider}>
            <View style={stylesThemed.line} />
            <Text style={stylesThemed.dividerText}>or</Text>
            <View style={stylesThemed.line} />
          </View>

          <Pressable
            style={[stylesThemed.social, isSubmitDisabled && stylesThemed.socialDisabled]}
            onPress={() => onSocial('google')}
            disabled={isSubmitDisabled}>
            {socialBusy === 'google' ? (
              <ActivityIndicator color={UI.text} />
            ) : (
              <>
                <Feather name="chrome" size={16} color={UI.text} />
                <Text style={stylesThemed.socialText}>Continue with Google</Text>
              </>
            )}
          </Pressable>

          {Platform.OS === 'ios' ? (
            <Pressable
              style={[stylesThemed.social, stylesThemed.socialDisabled]}
              onPress={onAppleComingSoon}
              disabled={isSubmitDisabled}>
              <Feather name="smartphone" size={16} color={UI.text} />
              <Text style={stylesThemed.socialText}>Continue with Apple - Coming soon</Text>
            </Pressable>
          ) : null}
        </View>

        <Text style={stylesThemed.footnote}>
          Every task is saved to your authenticated DROME account.
        </Text>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
