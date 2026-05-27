import { Feather } from '@expo/vector-icons';
import { useFonts } from 'expo-font';
import { useRouter } from 'expo-router';
import {
  DMMono_400Regular,
  DMMono_500Medium,
} from '@expo-google-fonts/dm-mono';
import { Syne_700Bold, Syne_800ExtraBold } from '@expo-google-fonts/syne';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { trackEvent, trackTaskCreated } from '@/utils/analytics';
import {
  clearOnboardingFirstTaskDraft,
  clearFirstRhythmDraft,
  getOnboardingFirstTaskDraft,
  hasCompletedOnboarding,
  markOnboardingCompleted,
  setOnboardingFirstRhythmDraft,
  setOnboardingFirstTaskDraft,
  setOnboardingDestination,
  setOnboardingIntent,
  setPreferredWorkTime,
} from '@/utils/onboarding';
import {
  getCurrentUserProfile,
  getSuggestedDisplayName,
  isValidDisplayName,
  updateUserProfile,
} from '@/utils/profile';
import { requestNotificationPermission } from '@/utils/notifications';
import { enrichManualTaskInput } from '@/utils/taskInputEnrichment';
import { createTasksFromDrafts } from '@/utils/taskStore';

const UI = {
  bg: '#030508',
  panel: 'rgba(18, 23, 33, 0.78)',
  panelSoft: 'rgba(255, 255, 255, 0.045)',
  border: 'rgba(255, 255, 255, 0.10)',
  borderBlue: 'rgba(78, 139, 255, 0.45)',
  text: '#F4F7FF',
  muted: 'rgba(244, 247, 255, 0.58)',
  faint: 'rgba(244, 247, 255, 0.36)',
  blue: '#4E8BFF',
  blue2: '#86B7FF',
  cta: '#EDF4FF',
};

const TYPE = {
  sans: Platform.select({ ios: 'System', android: 'sans-serif', default: 'Arial' }),
  medium: Platform.select({ ios: 'System', android: 'sans-serif-medium', default: 'Arial' }),
};

type AuthMode = 'login' | 'signup';
type OnboardingStep =
  | 'hook'
  | 'explainer'
  | 'intent'
  | 'first_action'
  | 'task_preview'
  | 'rhythm_preview'
  | 'circle_preview'
  | 'auth'
  | 'name'
  | 'work_time'
  | 'notifications';
type Intent = 'tasks' | 'routines' | 'people' | 'explore';

const INTENTS: { value: Intent; title: string; copy: string }[] = [
  {
    value: 'tasks',
    title: 'I keep procrastinating tasks',
    copy: 'Turn messy thoughts into a next step.',
  },
  {
    value: 'routines',
    title: 'I want to build routines',
    copy: 'Create rhythms you can actually keep.',
  },
  {
    value: 'people',
    title: 'I want to lock in with people',
    copy: 'Join CIRCLE rooms for accountability.',
  },
  {
    value: 'explore',
    title: 'I just want to explore',
    copy: 'Take me to the app.',
  },
];

const WORK_TIMES = ['Morning', 'Afternoon', 'Evening', 'Night'];
function destinationForIntent(intent: Intent) {
  if (intent === 'routines') return '/(app)/rhythms';
  if (intent === 'people') return '/circle';
  return '/(app)';
}

function cleanedName(value: string) {
  return value.replace(/\s+/g, ' ').trim();
}

function taskPayloadFromText(value: string) {
  const title = value.trim();
  const enriched = enrichManualTaskInput(title);
  return {
    title,
    category: enriched?.category ?? 'focus',
    importance: enriched?.importance ?? 'a_lot',
    difficulty: enriched?.difficulty ?? '3',
    type: enriched?.estimated_minutes ? `estimate_${enriched.estimated_minutes}` : null,
    estimated_minutes: enriched?.estimated_minutes ?? null,
    preferred_time: enriched?.preferred_time ?? 'anytime',
    due_date: enriched?.due_date ?? null,
    due_time: enriched?.due_time ?? null,
    source: 'onboarding_first_task',
    status: 'active',
    is_actionable: true,
  };
}

function cleanPreviewTitle(value: string) {
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text) return 'One small thing';
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function rhythmPreviewFromText(value: string) {
  const text = value.replace(/\s+/g, ' ').trim();
  const normalized = text.toLowerCase();
  const title = text
    .replace(/\b(every|daily|weekly|monthly|nightly|morning|afternoon|evening|night)\b/gi, '')
    .replace(/\b\d+\s*(x|times)\s*(a|per)?\s*week\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  const frequencyMatch = normalized.match(/\b(\d+)\s*(x|times)\s*(a|per)?\s*week\b/);
  const cadence = frequencyMatch
    ? `${frequencyMatch[1]}x/week`
    : /\bevery\s+(morning|afternoon|evening|night|day)\b/.test(normalized) || /\bdaily\b/.test(normalized)
      ? 'Daily'
      : 'Rhythm draft';

  return {
    title: cleanPreviewTitle(title || text || 'New rhythm'),
    cadence,
  };
}

export default function OnboardingIndex() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const {
    user,
    isLoading: authLoading,
    signIn,
    signUp,
    signInWithGoogle,
    signInWithApple,
  } = useAuth();

  const [mode, setMode] = useState<AuthMode>('signup');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [socialBusy, setSocialBusy] = useState<string | null>(null);

  const [checkingOnboarding, setCheckingOnboarding] = useState(true);
  const [step, setStep] = useState<OnboardingStep>('hook');
  const [dromeName, setDromeName] = useState('');
  const [intent, setIntent] = useState<Intent>('explore');
  const [firstTaskText, setFirstTaskText] = useState('');
  const [rhythmText, setRhythmText] = useState('');
  const [workTime, setWorkTime] = useState('');
  const [finalOnboardingDestination, setFinalOnboardingDestination] = useState('/(app)');
  const [authTitle, setAuthTitle] = useState('Save your progress?');
  const [authCopy, setAuthCopy] = useState('Create an account so DROME can keep your tasks, rhythms, Flow States, and CIRCLE rooms synced.');
  const [onboardingMessage, setOnboardingMessage] = useState<string | null>(null);
  const [savingOnboarding, setSavingOnboarding] = useState(false);
  const didTrackStartedRef = useRef(false);

  const [fontsLoaded] = useFonts({
    Syne_700Bold,
    Syne_800ExtraBold,
    DMMono_400Regular,
    DMMono_500Medium,
  });

  useEffect(() => {
    let mounted = true;

    async function loadOnboardingState() {
      if (!user?.id) {
        if (mounted) {
          if (!didTrackStartedRef.current) {
            didTrackStartedRef.current = true;
            trackEvent('onboarding_preauth_started');
          }
          setCheckingOnboarding(false);
        }
        return;
      }

      try {
        const completed = await hasCompletedOnboarding();
        if (!mounted) return;
        if (completed) {
          router.replace('/(app)' as never);
          return;
        }

        if (!didTrackStartedRef.current) {
          didTrackStartedRef.current = true;
          trackEvent('onboarding_preauth_started', { authenticated: true });
        }

        try {
          const profile = await getCurrentUserProfile();
          if (mounted) {
            setDromeName(profile?.display_name ?? getSuggestedDisplayName(user));
          }
        } catch {
          if (mounted) {
            setDromeName(getSuggestedDisplayName(user));
          }
        }
        if (mounted && step === 'auth') {
          setStep('name');
        }
        if (mounted && step === 'hook') {
          setStep('name');
        }
      } finally {
        if (mounted) {
          setCheckingOnboarding(false);
        }
      }
    }

    void loadOnboardingState();
    return () => {
      mounted = false;
    };
  }, [router, step, user]);

  useEffect(() => {
    if (step === 'auth') {
      trackEvent('onboarding_auth_prompt_viewed', { intent });
    }
  }, [intent, step]);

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
          paddingTop: insets.top + 34,
          paddingBottom: Math.max(insets.bottom, 18) + 30,
          paddingHorizontal: 22,
          justifyContent: 'center',
        },
        topScroll: {
          justifyContent: 'flex-start',
        },
        wordmark: {
          fontFamily: TYPE.sans,
          fontSize: 14,
          fontWeight: '700',
          letterSpacing: 3.2,
          color: UI.text,
          marginBottom: 34,
        },
        hookMark: {
          textAlign: 'center',
          marginBottom: 62,
        },
        hookLine: {
          textAlign: 'center',
          fontFamily: TYPE.sans,
          fontSize: 31,
          lineHeight: 39,
          fontWeight: '700',
          color: UI.text,
          marginBottom: 10,
        },
        heading: {
          fontFamily: TYPE.sans,
          fontSize: 30,
          lineHeight: 36,
          fontWeight: '700',
          color: UI.text,
          marginBottom: 10,
        },
        copy: {
          fontFamily: TYPE.sans,
          fontSize: 14,
          lineHeight: 21,
          color: UI.muted,
          marginBottom: 24,
        },
        explainerCopy: {
          fontFamily: TYPE.sans,
          fontSize: 20,
          lineHeight: 31,
          color: UI.text,
          marginBottom: 28,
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
        option: {
          borderRadius: 18,
          padding: 15,
          marginBottom: 12,
          backgroundColor: UI.panelSoft,
          borderWidth: 1,
          borderColor: UI.border,
        },
        optionActive: {
          borderColor: UI.borderBlue,
          backgroundColor: 'rgba(78, 139, 255, 0.14)',
        },
        optionTitle: {
          fontFamily: TYPE.medium,
          fontSize: 14,
          fontWeight: '600',
          color: UI.text,
          marginBottom: 5,
        },
        optionCopy: {
          fontFamily: TYPE.sans,
          fontSize: 12,
          lineHeight: 18,
          color: UI.muted,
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
          minHeight: 52,
          borderRadius: 14,
          paddingHorizontal: 14,
          paddingVertical: 12,
          marginBottom: 12,
          backgroundColor: 'rgba(255, 255, 255, 0.045)',
          borderWidth: 1,
          borderColor: UI.border,
          fontFamily: TYPE.sans,
          fontSize: 15,
          color: UI.text,
        },
        textArea: {
          minHeight: 112,
          textAlignVertical: 'top',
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
          minHeight: 54,
          borderRadius: 27,
          alignItems: 'center',
          justifyContent: 'center',
          marginTop: 6,
          paddingHorizontal: 18,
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
        secondary: {
          minHeight: 50,
          borderRadius: 25,
          alignItems: 'center',
          justifyContent: 'center',
          marginTop: 10,
          paddingHorizontal: 18,
          backgroundColor: UI.panelSoft,
          borderWidth: 1,
          borderColor: UI.border,
        },
        secondaryText: {
          fontFamily: TYPE.medium,
          fontSize: 13,
          fontWeight: '600',
          color: UI.text,
        },
        textButton: {
          minHeight: 44,
          alignItems: 'center',
          justifyContent: 'center',
          marginTop: 8,
        },
        textButtonLabel: {
          fontFamily: TYPE.sans,
          fontSize: 12,
          color: UI.muted,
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

  const goNext = useCallback((nextStep: OnboardingStep) => {
    setOnboardingMessage(null);
    setStep(nextStep);
  }, []);

  async function setFinalDestination(destination: string) {
    setFinalOnboardingDestination(destination);
    await setOnboardingDestination(destination);
  }

  async function returnToIntentSelection() {
    setOnboardingMessage(null);
    setFinalOnboardingDestination('/(app)');
    await setOnboardingDestination('/(app)');
    await clearOnboardingFirstTaskDraft();
    await clearFirstRhythmDraft();
    goNext('intent');
  }

  function openAuthGate(title = 'Save your progress?', copy = 'Create an account so DROME can keep your tasks, rhythms, Flow States, and CIRCLE rooms synced.') {
    setAuthTitle(title);
    setAuthCopy(copy);
    setMessage(null);
    goNext(user?.id ? 'name' : 'auth');
  }

  async function savePendingFirstTaskAfterAuth() {
    if (!user?.id) return;
    const draft = (await getOnboardingFirstTaskDraft()).trim();
    if (!draft) return;

    const payload = taskPayloadFromText(draft);
    await createTasksFromDrafts([payload], { userId: user.id, source: 'onboarding_first_task' });
    trackTaskCreated(user.id, payload);
    trackEvent('onboarding_first_task_saved', {
      has_estimated_minutes: Boolean(payload.estimated_minutes),
      preferred_time: payload.preferred_time,
      category: payload.category,
    });
    await clearOnboardingFirstTaskDraft();
  }

  async function completeOnboarding(destination = destinationForIntent(intent)) {
    const finalDestination = destination || finalOnboardingDestination || '/(app)';
    try {
      await savePendingFirstTaskAfterAuth();
    } catch (error) {
      if (__DEV__) {
        console.warn('[onboarding] first task save skipped:', error instanceof Error ? error.message : error);
      }
    }
    await markOnboardingCompleted();
    trackEvent('onboarding_completed', { intent, destination: finalDestination });
    router.replace(finalDestination as never);
  }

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

    const data = result.data as { session?: unknown; user?: unknown } | null;
    if (mode === 'signup' && !data?.session && data?.user) {
      setMessage('Check your email to confirm your account, then log in.');
      return;
    }
    trackEvent('onboarding_auth_completed', { method: 'email', mode });
    setMessage(null);
  }

  async function onSocial(provider: 'google' | 'apple') {
    setMessage(null);
    setSocialBusy(provider);

    const result = provider === 'google' ? await signInWithGoogle() : await signInWithApple();

    setSocialBusy(null);

    if (!result.ok) {
      if (__DEV__) console.log(`[auth] ${provider} error:`, result.message);
      setMessage(result.message || 'Could not continue right now.');
      return;
    }
    trackEvent('onboarding_auth_completed', { method: provider });
  }

  async function saveName() {
    if (savingOnboarding) return;
    const name = cleanedName(dromeName);
    if (!isValidDisplayName(name)) {
      setOnboardingMessage('Choose a name between 2 and 24 characters.');
      return;
    }

    setSavingOnboarding(true);
    setOnboardingMessage(null);
    try {
      await updateUserProfile({ displayName: name });
      trackEvent('onboarding_name_saved', { has_display_name: true });
      goNext('work_time');
    } catch {
      setOnboardingMessage('Could not save your DROME name right now.');
    } finally {
      setSavingOnboarding(false);
    }
  }

  async function chooseIntent(nextIntent: Intent) {
    setIntent(nextIntent);
    await setFinalDestination(destinationForIntent(nextIntent));
    await setOnboardingIntent(nextIntent);
    trackEvent('onboarding_intent_selected', { intent: nextIntent });
    if (nextIntent === 'people') {
      goNext('circle_preview');
      return;
    }
    if (nextIntent === 'explore') {
      await setFinalDestination('/(app)');
      openAuthGate('Create an account to explore DROME', 'DROME saves your progress to your account so you can come back without losing the thread.');
      return;
    }
    goNext('first_action');
  }

  async function saveFirstTask() {
    const title = firstTaskText.trim();
    if (!title) {
      setOnboardingMessage('Add one thing or skip for now.');
      return;
    }
    await setOnboardingFirstTaskDraft(title);
    await setFinalDestination('/(app)');
    trackEvent('onboarding_first_task_draft_saved', { has_text: true });
    goNext('task_preview');
  }

  async function openRhythmSetup() {
    const draft = rhythmText.trim();
    if (draft) {
      await setOnboardingFirstRhythmDraft(draft);
      trackEvent('onboarding_first_rhythm_draft_saved', { has_text: true });
    } else {
      setOnboardingMessage('Add one rhythm or go back.');
      return;
    }
    await setFinalDestination('/(app)/rhythms');
    goNext('rhythm_preview');
  }

  async function saveWorkTime(value: string) {
    setWorkTime(value);
    await setPreferredWorkTime(value.toLowerCase());
  }

  async function finishWithNotifications(allow: boolean) {
    if (savingOnboarding) return;
    setSavingOnboarding(true);
    setOnboardingMessage(null);
    trackEvent('onboarding_notifications_prompted', { accepted: allow });
    try {
      if (allow) {
        const permissionResult = await requestNotificationPermission();
        if (__DEV__ && !permissionResult?.ok) {
          const reason = 'reason' in permissionResult ? permissionResult.reason : 'not_granted';
          console.warn('[onboarding] notification permission skipped:', reason);
        }
      }
      await completeOnboarding(finalOnboardingDestination);
    } finally {
      setSavingOnboarding(false);
    }
  }

  async function devSkipOnboarding() {
    await markOnboardingCompleted();
    trackEvent('onboarding_completed', { intent: 'dev_skip' });
    router.replace('/(app)' as never);
  }

  if (!fontsLoaded || authLoading || checkingOnboarding) {
    return (
      <View style={stylesThemed.centered}>
        <ActivityIndicator color={UI.blue} size="large" />
      </View>
    );
  }

  const isSubmitDisabled = busy || socialBusy !== null;

  if (step === 'auth') {
    return (
      <KeyboardAvoidingView
        style={stylesThemed.root}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          contentContainerStyle={stylesThemed.scroll}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}>
          <Text style={stylesThemed.wordmark}>DROME</Text>
          <Text style={stylesThemed.heading}>{authTitle}</Text>
          <Text style={stylesThemed.copy}>{authCopy}</Text>

          <View style={stylesThemed.card}>
            <View style={stylesThemed.toggle}>
              {(['signup', 'login'] as AuthMode[]).map((item) => {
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
                      {item === 'login' ? 'Sign in' : 'Create account'}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {message ? <Text style={stylesThemed.banner}>{message}</Text> : null}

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
                style={[stylesThemed.social, isSubmitDisabled && stylesThemed.socialDisabled]}
                onPress={() => onSocial('apple')}
                disabled={isSubmitDisabled}>
                {socialBusy === 'apple' ? (
                  <ActivityIndicator color={UI.text} />
                ) : (
                  <>
                    <Feather name="smartphone" size={16} color={UI.text} />
                    <Text style={stylesThemed.socialText}>Continue with Apple</Text>
                  </>
                )}
              </Pressable>
            ) : null}

            <View style={stylesThemed.divider}>
              <View style={stylesThemed.line} />
              <Text style={stylesThemed.dividerText}>email</Text>
              <View style={stylesThemed.line} />
            </View>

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
                  {mode === 'login' ? 'Sign in' : 'Create account'}
                </Text>
              )}
            </Pressable>

            <Pressable
              style={stylesThemed.textButton}
              onPress={() => {
                setMode((current) => (current === 'login' ? 'signup' : 'login'));
                setMessage(null);
              }}
              disabled={isSubmitDisabled}>
              <Text style={stylesThemed.textButtonLabel}>
                {mode === 'login' ? 'New here? Create account' : 'Already have an account? Sign in'}
              </Text>
            </Pressable>
          </View>

          <Text style={stylesThemed.footnote}>
            Every task is saved to your authenticated DROME account.
          </Text>
        </ScrollView>
      </KeyboardAvoidingView>
    );
  }

  const primaryDisabled = savingOnboarding;
  const taskPreview = taskPayloadFromText(firstTaskText);
  const rhythmPreview = rhythmPreviewFromText(rhythmText);

  return (
    <KeyboardAvoidingView
      style={stylesThemed.root}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        contentContainerStyle={[
          stylesThemed.scroll,
          step !== 'hook' && stylesThemed.topScroll,
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}>
        <Text style={[stylesThemed.wordmark, step === 'hook' && stylesThemed.hookMark]}>DROME</Text>

        {step === 'hook' ? (
          <>
            <Text style={stylesThemed.hookLine}>You know what you need to do.</Text>
            <Text style={stylesThemed.hookLine}>You just can&apos;t start.</Text>
            <Text style={stylesThemed.hookLine}>DROME fixes that.</Text>
            <Pressable style={stylesThemed.primary} onPress={() => goNext('explainer')}>
              <Text style={stylesThemed.primaryText}>Try it now</Text>
            </Pressable>
            {__DEV__ ? (
              <Pressable style={stylesThemed.textButton} onPress={devSkipOnboarding}>
                <Text style={stylesThemed.textButtonLabel}>Skip onboarding</Text>
              </Pressable>
            ) : null}
          </>
        ) : null}

        {step === 'name' ? (
          <>
            <Text style={stylesThemed.heading}>What should people call you?</Text>
            <Text style={stylesThemed.copy}>This is shown in CIRCLE rooms.</Text>
            <TextInput
              value={dromeName}
              onChangeText={(value) => {
                setDromeName(value.slice(0, 32));
                setOnboardingMessage(null);
              }}
              placeholder="Your DROME name"
              placeholderTextColor={UI.faint}
              autoCapitalize="words"
              style={stylesThemed.input}
              editable={!savingOnboarding}
            />
            {onboardingMessage ? <Text style={stylesThemed.banner}>{onboardingMessage}</Text> : null}
            <Pressable
              style={[stylesThemed.primary, primaryDisabled && stylesThemed.primaryDisabled]}
              disabled={primaryDisabled}
              onPress={saveName}>
              {savingOnboarding ? <ActivityIndicator color="#07111E" /> : <Text style={stylesThemed.primaryText}>Continue</Text>}
            </Pressable>
          </>
        ) : null}

        {step === 'explainer' ? (
          <>
            <Text style={stylesThemed.heading}>DROME helps you move.</Text>
            <Text style={stylesThemed.explainerCopy}>
              Dump what&apos;s on your mind.{'\n'}
              Pick one thing.{'\n'}
              Lock in alone or with people.{'\n'}
              Build consistency with less pressure.
            </Text>
            <Pressable
              style={stylesThemed.primary}
              onPress={() => {
                trackEvent('onboarding_explainer_viewed');
                goNext('intent');
              }}>
              <Text style={stylesThemed.primaryText}>Continue</Text>
            </Pressable>
          </>
        ) : null}

        {step === 'intent' ? (
          <>
            <Text style={stylesThemed.heading}>What do you want help with first?</Text>
            <View style={stylesThemed.card}>
              {INTENTS.map((item) => (
                <Pressable
                  key={item.value}
                  style={[stylesThemed.option, intent === item.value && stylesThemed.optionActive]}
                  onPress={() => chooseIntent(item.value)}>
                  <Text style={stylesThemed.optionTitle}>{item.title}</Text>
                  <Text style={stylesThemed.optionCopy}>{item.copy}</Text>
                </Pressable>
              ))}
            </View>
          </>
        ) : null}

        {step === 'first_action' ? (
          <>
            {intent === 'tasks' ? (
              <>
                <Text style={stylesThemed.heading}>What&apos;s one thing you&apos;ve been avoiding?</Text>
                <TextInput
                  value={firstTaskText}
                  onChangeText={(value) => {
                    setFirstTaskText(value);
                    setOnboardingMessage(null);
                  }}
                  placeholder="Study Chapter 3, clean my room..."
                  placeholderTextColor={UI.faint}
                  multiline
                  style={[stylesThemed.input, stylesThemed.textArea]}
                  editable={!savingOnboarding}
                />
                {onboardingMessage ? <Text style={stylesThemed.banner}>{onboardingMessage}</Text> : null}
                <Pressable
                  style={[stylesThemed.primary, primaryDisabled && stylesThemed.primaryDisabled]}
                  disabled={primaryDisabled}
                  onPress={saveFirstTask}>
                  {savingOnboarding ? (
                    <ActivityIndicator color="#07111E" />
                  ) : (
                    <Text style={stylesThemed.primaryText}>{user?.id ? 'Save as task' : 'Continue'}</Text>
                  )}
                </Pressable>
                <Pressable
                  style={stylesThemed.secondary}
                  onPress={() => {
                    trackEvent('onboarding_skipped_first_action', { intent });
                    void returnToIntentSelection();
                  }}>
                  <Text style={stylesThemed.secondaryText}>Skip for now</Text>
                </Pressable>
              </>
            ) : null}

            {intent === 'routines' ? (
              <>
                <Text style={stylesThemed.heading}>What&apos;s something you want to do regularly?</Text>
                <TextInput
                  value={rhythmText}
                  onChangeText={setRhythmText}
                  placeholder="Gym 3 times a week, read every night..."
                  placeholderTextColor={UI.faint}
                  multiline
                  style={[stylesThemed.input, stylesThemed.textArea]}
                />
                <Pressable style={stylesThemed.primary} onPress={openRhythmSetup}>
                  <Text style={stylesThemed.primaryText}>{user?.id ? 'Create rhythm' : 'Continue'}</Text>
                </Pressable>
                <Pressable
                  style={stylesThemed.secondary}
                  onPress={() => {
                    trackEvent('onboarding_skipped_first_action', { intent });
                    void returnToIntentSelection();
                  }}>
                  <Text style={stylesThemed.secondaryText}>Skip for now</Text>
                </Pressable>
              </>
            ) : null}
          </>
        ) : null}

        {step === 'circle_preview' ? (
          <>
            <Text style={stylesThemed.heading}>Lock in with people.</Text>
            <Text style={stylesThemed.copy}>CIRCLE is a quiet room for shared accountability. No chat. No noise.</Text>
            <View style={stylesThemed.card}>
              {['Private rooms', 'Public lock-in rooms', 'End with a receipt'].map((item) => (
                <View key={item} style={stylesThemed.option}>
                  <Text style={stylesThemed.optionTitle}>{item}</Text>
                </View>
              ))}
            </View>
            <Pressable
              style={stylesThemed.primary}
              onPress={async () => {
                await setFinalDestination('/circle');
                openAuthGate();
              }}>
              <Text style={stylesThemed.primaryText}>Save progress</Text>
            </Pressable>
            <Pressable style={stylesThemed.secondary} onPress={() => void returnToIntentSelection()}>
              <Text style={stylesThemed.secondaryText}>Back</Text>
            </Pressable>
            <Pressable
              style={stylesThemed.textButton}
              onPress={() => {
                trackEvent('onboarding_skipped_first_action', { intent });
                void returnToIntentSelection();
              }}>
              <Text style={stylesThemed.textButtonLabel}>Maybe later</Text>
            </Pressable>
          </>
        ) : null}

        {step === 'task_preview' ? (
          <>
            <Text style={stylesThemed.heading}>Next step found</Text>
            <View style={stylesThemed.card}>
              <Text style={stylesThemed.optionTitle}>{cleanPreviewTitle(taskPreview.title || firstTaskText)}</Text>
              <Text style={stylesThemed.optionCopy}>
                {taskPreview.estimated_minutes ? `Start with ${Math.min(taskPreview.estimated_minutes, 10)} minutes.` : 'Make it tiny: open the material.'}
              </Text>
            </View>
            <Pressable
              style={stylesThemed.primary}
              onPress={() => openAuthGate()}>
              <Text style={stylesThemed.primaryText}>Save progress</Text>
            </Pressable>
            <Pressable
              style={stylesThemed.secondary}
              onPress={async () => {
                await clearOnboardingFirstTaskDraft();
                setFirstTaskText('');
                goNext('first_action');
              }}>
              <Text style={stylesThemed.secondaryText}>Try another</Text>
            </Pressable>
            <Pressable style={stylesThemed.textButton} onPress={() => void returnToIntentSelection()}>
              <Text style={stylesThemed.textButtonLabel}>Back</Text>
            </Pressable>
          </>
        ) : null}

        {step === 'rhythm_preview' ? (
          <>
            <Text style={stylesThemed.heading}>Rhythm found</Text>
            <View style={stylesThemed.card}>
              <Text style={stylesThemed.optionTitle}>{rhythmPreview.title}</Text>
              <Text style={stylesThemed.optionCopy}>{rhythmPreview.cadence}</Text>
              <Text style={[stylesThemed.optionCopy, { marginTop: 12 }]}>
                We&apos;ll help you turn this into a rhythm after you save progress.
              </Text>
            </View>
            <Pressable
              style={stylesThemed.primary}
              onPress={() => openAuthGate()}>
              <Text style={stylesThemed.primaryText}>Save progress</Text>
            </Pressable>
            <Pressable
              style={stylesThemed.secondary}
              onPress={async () => {
                await clearFirstRhythmDraft();
                setRhythmText('');
                goNext('first_action');
              }}>
              <Text style={stylesThemed.secondaryText}>Try another</Text>
            </Pressable>
            <Pressable style={stylesThemed.textButton} onPress={() => void returnToIntentSelection()}>
              <Text style={stylesThemed.textButtonLabel}>Back</Text>
            </Pressable>
          </>
        ) : null}

        {step === 'work_time' ? (
          <>
            <Text style={stylesThemed.heading}>When do you usually work best?</Text>
            <View style={stylesThemed.card}>
              {WORK_TIMES.map((item) => (
                <Pressable
                  key={item}
                  style={[stylesThemed.option, workTime === item && stylesThemed.optionActive]}
                  onPress={() => saveWorkTime(item)}>
                  <Text style={stylesThemed.optionTitle}>{item}</Text>
                </Pressable>
              ))}
            </View>
            <Pressable style={stylesThemed.primary} onPress={() => goNext('notifications')}>
              <Text style={stylesThemed.primaryText}>Continue</Text>
            </Pressable>
          </>
        ) : null}

        {step === 'notifications' ? (
          <>
            <Text style={stylesThemed.heading}>DROME works best when it can reach you.</Text>
            <Text style={stylesThemed.copy}>We&apos;ll nudge you when it helps you act - not randomly.</Text>
            <Pressable
              style={[stylesThemed.primary, primaryDisabled && stylesThemed.primaryDisabled]}
              disabled={primaryDisabled}
              onPress={() => finishWithNotifications(true)}>
              {savingOnboarding ? <ActivityIndicator color="#07111E" /> : <Text style={stylesThemed.primaryText}>Allow notifications</Text>}
            </Pressable>
            <Pressable
              style={[stylesThemed.secondary, primaryDisabled && stylesThemed.primaryDisabled]}
              disabled={primaryDisabled}
              onPress={() => finishWithNotifications(false)}>
              <Text style={stylesThemed.secondaryText}>Not now</Text>
            </Pressable>
          </>
        ) : null}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
