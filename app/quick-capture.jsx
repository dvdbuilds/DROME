import { Feather } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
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
  analyzeTaskActionability,
  buildActionableReplacement,
} from '@/utils/actionability';
import { trackBehavioralEvent } from '@/utils/behavioralEvents';
import {
  clearPendingQuickCaptureDraft,
  getPendingQuickCapturePayload,
  normalizeQuickCapturePayload,
  setPendingQuickCapturePayload,
} from '@/utils/quickCapture';
import {
  clearPendingExternalIntake,
  markPendingExternalIntakeHandled,
  setPendingExternalIntake,
} from '@/utils/intakeRouter';
import { enrichManualTaskInput } from '@/utils/taskInputEnrichment';
import { getExecutionQueue } from '@/utils/taskManager';
import { createTaskFromDraft } from '@/utils/taskStore';

const UI = {
  bg: '#030508',
  panel: 'rgba(18, 23, 33, 0.82)',
  panelSoft: 'rgba(255, 255, 255, 0.055)',
  border: 'rgba(255, 255, 255, 0.10)',
  borderBlue: 'rgba(78, 139, 255, 0.45)',
  text: '#F4F7FF',
  muted: 'rgba(244, 247, 255, 0.62)',
  faint: 'rgba(244, 247, 255, 0.38)',
  blue: '#4E8BFF',
  cta: '#EDF4FF',
  danger: '#FFB4B4',
};

const TYPE = {
  sans: Platform.select({ ios: 'System', android: 'sans-serif', default: 'Arial' }),
  medium: Platform.select({ ios: 'System', android: 'sans-serif-medium', default: 'Arial' }),
};

function buildQuickCaptureDraft(title, patch = {}, captureSource = 'quick_capture') {
  const enriched = enrichManualTaskInput(title);
  return {
    title,
    category: enriched?.category ?? 'focus',
    importance: enriched?.importance ?? 'a_lot',
    difficulty: enriched?.difficulty ?? '3',
    estimated_minutes: enriched?.estimated_minutes ?? null,
    preferred_time: enriched?.preferred_time ?? 'anytime',
    due_date: enriched?.due_date ?? null,
    due_time: enriched?.due_time ?? null,
    source: captureSource,
    status: 'active',
    is_actionable: true,
    non_actionable_reason: null,
    original_text: null,
    ...patch,
  };
}

function normalizeCaptureTitle(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

async function findRecentQuickCaptureDuplicate(userId, title) {
  const normalizedTitle = normalizeCaptureTitle(title);
  if (!userId || !normalizedTitle) return null;

  const recentCutoffMs = 5 * 60 * 1000;
  const now = Date.now();
  const queue = await getExecutionQueue(userId, { localOnly: true }).catch(() => []);
  return queue.find((item) => {
    if (!['quick_capture', 'deep_link', 'android_share', 'ios_shortcut', 'share'].includes(item?.source)) return false;
    if (normalizeCaptureTitle(item.title) !== normalizedTitle) return false;
    const createdAt = new Date(item.created_at ?? item.updated_at ?? 0).getTime();
    return Number.isFinite(createdAt) && now - createdAt >= 0 && now - createdAt <= recentCutoffMs;
  }) ?? null;
}

export default function QuickCaptureScreen() {
  const router = useRouter();
  const params = useLocalSearchParams();
  const insets = useSafeAreaInsets();
  const inputRef = useRef(null);
  const loadedPendingDraft = useRef(false);
  const lastAppliedParamText = useRef(null);
  const parkedLoggedOutDraft = useRef(false);
  const { isLoading, user } = useAuth();

  const routePayload = useMemo(
    () =>
      normalizeQuickCapturePayload({
        text: params.text,
        title: params.title,
        url: params.url,
        source: params.source,
      }, { source: 'deep_link' }),
    [params.source, params.text, params.title, params.url],
  );
  const initialParamText = routePayload.text;
  const [text, setText] = useState(initialParamText);
  const [captureSource, setCaptureSource] = useState(routePayload.source);
  const [initialReady, setInitialReady] = useState(false);
  const [message, setMessage] = useState(null);
  const [isSaving, setIsSaving] = useState(false);
  const [pendingActionability, setPendingActionability] = useState(null);
  const [actionableStep, setActionableStep] = useState('');

  useEffect(() => {
    let cancelled = false;

    async function loadInitialText() {
      if (initialParamText && lastAppliedParamText.current !== initialParamText) {
        lastAppliedParamText.current = initialParamText;
        await setPendingQuickCapturePayload(routePayload, { source: routePayload.source }).catch((error) => {
          if (__DEV__) {
            console.warn('[quick-capture] incoming draft park skipped:', error?.message ?? error);
          }
        });
        if (!cancelled) {
          setText(initialParamText);
          setCaptureSource(routePayload.source);
          setInitialReady(true);
        }
        await markPendingExternalIntakeHandled().catch((error) => {
          if (__DEV__) {
            console.warn('[quick-capture] pending intake handled skipped:', error?.message ?? error);
          }
        });
        return;
      }

      if (loadedPendingDraft.current) {
        if (!cancelled) {
          setInitialReady(true);
        }
        return;
      }
      loadedPendingDraft.current = true;
      const pending = await getPendingQuickCapturePayload().catch(() => null);
      if (!cancelled && pending?.text) {
        setText(pending.text);
        setCaptureSource(pending.source ?? 'quick_capture');
        await markPendingExternalIntakeHandled().catch((error) => {
          if (__DEV__) {
            console.warn('[quick-capture] pending intake handled skipped:', error?.message ?? error);
          }
        });
      }
      if (!cancelled) {
        setInitialReady(true);
      }
    }

    void loadInitialText();
    return () => {
      cancelled = true;
    };
  }, [initialParamText, routePayload]);

  useEffect(() => {
    if (isLoading || !initialReady || user?.id || parkedLoggedOutDraft.current) {
      return;
    }

    parkedLoggedOutDraft.current = true;
    const draft = text.trim() || initialParamText;
    void setPendingQuickCapturePayload({ text: draft, source: captureSource }, { source: captureSource })
      .catch((error) => {
        if (__DEV__) {
          console.warn('[quick-capture] draft park skipped:', error?.message ?? error);
        }
      })
      .finally(() => {
        router.replace('/(onboarding)');
      });
  }, [captureSource, initialParamText, initialReady, isLoading, router, text, user?.id]);

  useEffect(() => {
    if (!isLoading && user?.id) {
      requestAnimationFrame(() => inputRef.current?.focus?.());
    }
  }, [isLoading, user?.id]);

  async function saveDraft(draft, actionability = null) {
    if (!user?.id) {
      await setPendingQuickCapturePayload({ text: draft.title, source: draft.source }, { source: draft.source });
      router.replace('/(onboarding)');
      return;
    }

    setIsSaving(true);
    setMessage(null);

    try {
      const duplicate = await findRecentQuickCaptureDuplicate(user.id, draft.title);
      if (duplicate) {
        trackEvent('quick_capture_duplicate_reused', {
          source: draft.source ?? captureSource,
          category: duplicate.category ?? draft.category ?? null,
        });
      await clearPendingQuickCaptureDraft();
      await clearPendingExternalIntake().catch(() => {});
      setMessage('Saved. Back to your next move.');
      setTimeout(() => router.replace('/(app)'), 450);
      return;
      }

      const created = await createTaskFromDraft(draft, { userId: user.id, source: draft.source ?? captureSource });
      trackTaskCreated(user.id, created);
      trackEvent('quick_capture_saved', {
        source: draft.source ?? captureSource,
        was_actionable: draft.is_actionable !== false,
        reason: actionability?.reason ?? null,
        category: draft.category ?? null,
      });
      void trackBehavioralEvent('task_created', {
        userId: user.id,
        task_id: created?.id ?? null,
        task_category: created?.category ?? draft.category ?? null,
        difficulty_level: created?.difficulty ?? draft.difficulty ?? null,
        source: draft.source ?? captureSource,
        metadata: {
          is_actionable: draft.is_actionable !== false,
          has_estimated_minutes: Boolean(draft.estimated_minutes),
        },
      });
      await clearPendingQuickCaptureDraft();
      await clearPendingExternalIntake().catch(() => {});
      setMessage('Saved. Back to your next move.');
      setTimeout(() => router.replace('/(app)'), 450);
    } catch (error) {
      if (__DEV__) {
        console.warn('[quick-capture] save skipped:', error?.message ?? error);
      }
      setMessage('Could not save on this device. Try again.');
    } finally {
      setIsSaving(false);
    }
  }

  async function handleSaveAction() {
    const title = text.trim();
    if (!title) {
      setMessage('Add one clear action first.');
      inputRef.current?.focus?.();
      return;
    }

    const actionability = analyzeTaskActionability(title);
    if (!actionability.isActionable) {
      setPendingActionability(actionability);
      setActionableStep('');
      setMessage(null);
      return;
    }

    await saveDraft(buildQuickCaptureDraft(title, {}, captureSource), actionability);
  }

  async function handleSaveStep() {
    const step = actionableStep.trim();
    if (!step) {
      setMessage('Add one small action first.');
      return;
    }

    const replacement = buildActionableReplacement(text, step);
    await saveDraft(
      buildQuickCaptureDraft(replacement.title, {
        original_text: replacement.original_text,
        is_actionable: true,
        non_actionable_reason: pendingActionability?.reason ?? null,
      }, captureSource),
      pendingActionability,
    );
  }

  async function handleSaveOriginalAnyway() {
    const title = text.trim();
    if (!title) return;
    await saveDraft(
      buildQuickCaptureDraft(title, {
        is_actionable: false,
        non_actionable_reason: pendingActionability?.reason ?? null,
        original_text: title.slice(0, 160),
      }, captureSource),
      pendingActionability,
    );
  }

  async function handleCancel() {
    await clearPendingQuickCaptureDraft().catch(() => {});
    await clearPendingExternalIntake().catch(() => {});
    router.replace('/(app)');
  }

  async function sendToBrainDump() {
    const currentText = text.trim();
    if (!currentText) {
      setMessage('Add something first.');
      return;
    }

    await setPendingExternalIntake(
      { text: currentText, source: captureSource },
      { route: 'brain_dump', confidence: 1, reasons: ['user_override'], score: 99 },
    ).catch((error) => {
      if (__DEV__) {
        console.warn('[quick-capture] brain dump handoff skipped:', error?.message ?? error);
      }
    });
    await clearPendingQuickCaptureDraft().catch(() => {});
    if (__DEV__) {
      console.log('[external-intake] user override used', {
        from: 'quick_capture',
        to: 'brain_dump',
        source: captureSource,
      });
    }
    router.replace({
      pathname: '/brain-dump',
      params: { text: currentText, source: captureSource, external: '1' },
    });
  }

  const showClarifier = Boolean(pendingActionability);

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={[styles.root, { paddingTop: insets.top + 18, paddingBottom: insets.bottom + 18 }]}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <Pressable hitSlop={10} onPress={handleCancel} style={styles.iconButton}>
            <Feather name="x" size={18} color={UI.muted} />
          </Pressable>
          <Text style={styles.kicker}>Quick Capture</Text>
          <View style={styles.iconSpacer} />
        </View>

        <View style={styles.hero}>
          <View style={styles.mark}>
            <Feather name="zap" size={20} color={UI.blue} />
          </View>
          <Text style={styles.title}>Capture one action</Text>
          <Text style={styles.subtitle}>Drop the thought. DROME will help you act on it.</Text>
        </View>

        <View style={styles.card}>
          <Text style={styles.label}>Next action</Text>
          <TextInput
            ref={inputRef}
            value={text}
            onChangeText={(next) => {
              setText(next);
              setPendingActionability(null);
              setMessage(null);
            }}
            placeholder="Make it a clear next step"
            placeholderTextColor={UI.faint}
            style={styles.input}
            multiline
            maxLength={500}
            returnKeyType="done"
          />
          <Text style={styles.hint}>One clear action is enough.</Text>
        </View>

        {showClarifier ? (
          <View style={styles.clarifier}>
            <Text style={styles.clarifierTitle}>Make it a clear next step</Text>
            <Text style={styles.clarifierBody}>
              {pendingActionability?.prompt ?? "What's the next small action?"}
            </Text>
            <View style={styles.originalBox}>
              <Text style={styles.originalLabel}>Original</Text>
              <Text style={styles.originalText}>{text.trim()}</Text>
            </View>
            <TextInput
              value={actionableStep}
              onChangeText={(next) => {
                setActionableStep(next);
                setMessage(null);
              }}
              placeholder="One small action..."
              placeholderTextColor={UI.faint}
              style={[styles.input, styles.stepInput]}
              multiline
              maxLength={500}
            />
            <View style={styles.secondaryRow}>
              <Pressable
                disabled={isSaving}
                onPress={() => {
                  setPendingActionability(null);
                  setActionableStep('');
                  setMessage(null);
                }}
                style={styles.secondaryButton}>
                <Text style={styles.secondaryText}>Cancel</Text>
              </Pressable>
              <Pressable disabled={isSaving} onPress={handleSaveOriginalAnyway} style={styles.secondaryButton}>
                <Text style={styles.secondaryText}>Save original anyway</Text>
              </Pressable>
            </View>
            <Pressable disabled={isSaving} onPress={handleSaveStep} style={styles.primaryButton}>
              {isSaving ? <ActivityIndicator color="#07111E" /> : <Text style={styles.primaryText}>Save this step</Text>}
            </Pressable>
          </View>
        ) : (
          <>
            <Pressable disabled={isSaving} onPress={handleSaveAction} style={styles.primaryButton}>
              {isSaving ? <ActivityIndicator color="#07111E" /> : <Text style={styles.primaryText}>Save action</Text>}
            </Pressable>
            <Pressable disabled={isSaving || !text.trim()} onPress={sendToBrainDump} style={styles.secondaryCaptureButton}>
              <Text style={styles.secondaryText}>Break into actions</Text>
            </Pressable>
          </>
        )}

        {message ? (
          <Text style={[styles.message, message.includes('Could not') ? styles.messageError : null]}>
            {message}
          </Text>
        ) : null}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: UI.bg,
  },
  content: {
    flexGrow: 1,
    paddingHorizontal: 22,
    paddingBottom: 24,
  },
  header: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 34,
  },
  iconButton: {
    alignItems: 'center',
    backgroundColor: UI.panelSoft,
    borderColor: UI.border,
    borderRadius: 18,
    borderWidth: 1,
    height: 36,
    justifyContent: 'center',
    width: 36,
  },
  iconSpacer: {
    width: 36,
  },
  kicker: {
    color: UI.faint,
    fontFamily: TYPE.medium,
    fontSize: 12,
    letterSpacing: 0,
  },
  hero: {
    alignItems: 'center',
    marginBottom: 30,
  },
  mark: {
    alignItems: 'center',
    backgroundColor: 'rgba(78, 139, 255, 0.12)',
    borderColor: UI.borderBlue,
    borderRadius: 22,
    borderWidth: 1,
    height: 44,
    justifyContent: 'center',
    marginBottom: 18,
    width: 44,
  },
  title: {
    color: UI.text,
    fontFamily: TYPE.medium,
    fontSize: 30,
    letterSpacing: 0,
    lineHeight: 36,
    textAlign: 'center',
  },
  subtitle: {
    color: UI.muted,
    fontSize: 15,
    lineHeight: 22,
    marginTop: 10,
    maxWidth: 310,
    textAlign: 'center',
  },
  card: {
    backgroundColor: UI.panel,
    borderColor: UI.border,
    borderRadius: 22,
    borderWidth: 1,
    padding: 18,
  },
  label: {
    color: UI.faint,
    fontFamily: TYPE.medium,
    fontSize: 12,
    marginBottom: 10,
  },
  input: {
    color: UI.text,
    fontFamily: TYPE.sans,
    fontSize: 20,
    lineHeight: 28,
    minHeight: 96,
    padding: 0,
    textAlignVertical: 'top',
  },
  stepInput: {
    backgroundColor: UI.panelSoft,
    borderColor: UI.border,
    borderRadius: 16,
    borderWidth: 1,
    fontSize: 17,
    lineHeight: 24,
    marginTop: 14,
    minHeight: 82,
    padding: 14,
  },
  hint: {
    color: UI.faint,
    fontSize: 13,
    marginTop: 16,
  },
  clarifier: {
    backgroundColor: 'rgba(78, 139, 255, 0.08)',
    borderColor: UI.borderBlue,
    borderRadius: 22,
    borderWidth: 1,
    marginTop: 16,
    padding: 18,
  },
  clarifierTitle: {
    color: UI.text,
    fontFamily: TYPE.medium,
    fontSize: 19,
  },
  clarifierBody: {
    color: UI.muted,
    fontSize: 14,
    lineHeight: 21,
    marginTop: 8,
  },
  originalBox: {
    backgroundColor: 'rgba(255, 255, 255, 0.05)',
    borderColor: UI.border,
    borderRadius: 16,
    borderWidth: 1,
    marginTop: 14,
    padding: 13,
  },
  originalLabel: {
    color: UI.faint,
    fontSize: 11,
    marginBottom: 5,
  },
  originalText: {
    color: UI.text,
    fontSize: 14,
    lineHeight: 20,
  },
  primaryButton: {
    alignItems: 'center',
    backgroundColor: UI.cta,
    borderRadius: 18,
    justifyContent: 'center',
    marginTop: 18,
    minHeight: 54,
    paddingHorizontal: 18,
  },
  primaryText: {
    color: '#07111E',
    fontFamily: TYPE.medium,
    fontSize: 16,
  },
  secondaryRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 14,
  },
  secondaryButton: {
    alignItems: 'center',
    backgroundColor: UI.panelSoft,
    borderColor: UI.border,
    borderRadius: 16,
    borderWidth: 1,
    flex: 1,
    justifyContent: 'center',
    minHeight: 46,
    paddingHorizontal: 12,
  },
  secondaryCaptureButton: {
    alignItems: 'center',
    backgroundColor: UI.panelSoft,
    borderColor: UI.border,
    borderRadius: 16,
    borderWidth: 1,
    justifyContent: 'center',
    marginTop: 10,
    minHeight: 46,
    paddingHorizontal: 12,
  },
  secondaryText: {
    color: UI.muted,
    fontFamily: TYPE.medium,
    fontSize: 13,
    textAlign: 'center',
  },
  message: {
    color: UI.muted,
    fontSize: 14,
    lineHeight: 20,
    marginTop: 16,
    textAlign: 'center',
  },
  messageError: {
    color: UI.danger,
  },
});
