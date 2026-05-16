import {
  DMMono_400Regular,
  DMMono_500Medium,
} from '@expo-google-fonts/dm-mono';
import { Syne_700Bold, Syne_800ExtraBold } from '@expo-google-fonts/syne';
import { useState } from 'react';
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
import { useFonts } from 'expo-font';

import { fonts, palette } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useAuth } from '@/utils/AuthContext';

export default function OnboardingIndex() {
  const insets = useSafeAreaInsets();
  const scheme = useColorScheme();
  const colors = scheme === 'dark' ? palette.dark : palette.light;
  const { signIn, signUp, signInWithGoogle } = useAuth();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [fontsLoaded] = useFonts({
    Syne_700Bold,
    Syne_800ExtraBold,
    DMMono_400Regular,
    DMMono_500Medium,
  });

  async function onSignIn() {
    setMessage(null);
    if (!email.trim() || !password) {
      setMessage('Enter email and password.');
      return;
    }
    setBusy(true);
    const result = await signIn(email.trim(), password);
    setBusy(false);
    if (!result.ok) {
      setMessage(result.message);
    }
  }

  async function onSignUp() {
    setMessage(null);
    if (!email.trim() || !password) {
      setMessage('Enter email and password.');
      return;
    }
    if (password.length < 8) {
      setMessage('Use at least 8 characters for password.');
      return;
    }
    setBusy(true);
    const result = await signUp(email.trim(), password);
    setBusy(false);
    if (!result.ok) {
      setMessage(result.message);
      return;
    }
    if (!result.data?.session && result.data?.user) {
      setMessage('Check your email to confirm your account, then sign in.');
      return;
    }
  }

  async function onGoogle() {
    setMessage(null);
    setBusy(true);
    const result = await signInWithGoogle();
    setBusy(false);
    if (!result.ok) {
      setMessage(result.message);
    }
  }

  if (!fontsLoaded) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <ActivityIndicator color={colors.accent} size="large" />
      </View>
    );
  }

  const inputTint = Platform.OS === 'ios' ? undefined : '#888888';

  return (
    <KeyboardAvoidingView
      style={[styles.flex, { backgroundColor: colors.background }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        contentContainerStyle={[
          styles.scroll,
          {
            paddingTop: insets.top + 24,
            paddingBottom: insets.bottom + 24,
            paddingHorizontal: 24,
          },
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}>
        <Text style={[styles.logo, { color: colors.text }]}>DROME</Text>
        <Text style={[styles.tagline, { color: colors.textMuted, fontFamily: fonts.mono }]}>
          Focus on what matters. Sign in to continue.
        </Text>

        {message ? (
          <Text style={[styles.banner, { color: colors.text, backgroundColor: colors.surface }]}>
            {message}
          </Text>
        ) : null}

        <TextInput
          value={email}
          onChangeText={setEmail}
          placeholder="Email"
          placeholderTextColor={inputTint ?? colors.textMuted}
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          editable={!busy}
          style={[
            styles.input,
            {
              color: colors.text,
              borderColor: colors.border,
              fontFamily: fonts.mono,
              backgroundColor: colors.surface,
            },
          ]}
        />
        <TextInput
          value={password}
          onChangeText={setPassword}
          placeholder="Password"
          placeholderTextColor={inputTint ?? colors.textMuted}
          secureTextEntry
          editable={!busy}
          style={[
            styles.input,
            {
              color: colors.text,
              borderColor: colors.border,
              fontFamily: fonts.mono,
              backgroundColor: colors.surface,
              marginTop: 12,
            },
          ]}
        />

        <Pressable
          onPress={onSignIn}
          disabled={busy}
          style={({ pressed }) => ({
            marginTop: 22,
            borderRadius: 12,
            overflow: 'hidden',
            opacity: pressed && !busy ? 0.92 : busy ? 0.65 : 1,
          })}>
          <View style={[styles.primaryBtnInner, { backgroundColor: colors.accent }]}>
            {busy ? (
              <ActivityIndicator color="#FFFFFF" />
            ) : (
              <Text style={[styles.primaryBtnText, { fontFamily: fonts.display, color: '#FFFFFF' }]}>
                Sign in
              </Text>
            )}
          </View>
        </Pressable>

        <Pressable onPress={onSignUp} disabled={busy}>
          <Text style={[styles.link, { color: colors.accent, fontFamily: fonts.mono }]}>
            Create account
          </Text>
        </Pressable>

        <View style={[styles.sep, { backgroundColor: colors.border }]} />

        <Pressable onPress={onGoogle} disabled={busy} style={styles.googleWrap}>
          <Text style={[styles.googleLabel, { color: colors.textMuted, fontFamily: fonts.mono }]}>
            Continue with Google
          </Text>
        </Pressable>

        <Text style={[styles.footnote, { color: colors.textMuted, fontFamily: fonts.mono }]}>
          Sign in unlocks Focus (home). Apple sign-in comes after a developer account.
        </Text>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  scroll: { flexGrow: 1 },
  logo: {
    fontFamily: 'Syne_800ExtraBold',
    fontSize: 28,
    letterSpacing: 3,
    marginBottom: 8,
  },
  tagline: {
    fontSize: 13,
    lineHeight: 20,
    marginBottom: 28,
    letterSpacing: 0.3,
  },
  banner: {
    padding: 12,
    borderRadius: 10,
    marginBottom: 16,
    fontSize: 13,
    lineHeight: 19,
    overflow: 'hidden',
    fontFamily: 'DMMono_400Regular',
  },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: Platform.OS === 'ios' ? 14 : 10,
    fontSize: 15,
  },
  primaryBtnInner: {
    height: 52,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: {
    fontSize: 17,
  },
  link: {
    marginTop: 18,
    textAlign: 'center',
    fontSize: 13,
    letterSpacing: 0.4,
    textDecorationLine: 'underline',
  },
  sep: {
    height: 1,
    marginVertical: 22,
    alignSelf: 'stretch',
    opacity: 0.8,
  },
  googleWrap: {
    alignItems: 'center',
    paddingVertical: 8,
  },
  googleLabel: {
    fontSize: 13,
    letterSpacing: 0.6,
    textDecorationLine: 'underline',
  },
  footnote: {
    marginTop: 28,
    fontSize: 11,
    lineHeight: 16,
    opacity: 0.85,
  },
});
