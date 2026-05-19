import { Feather, MaterialCommunityIcons } from '@expo/vector-icons';
import NetInfo from '@react-native-community/netinfo';
import { useRouter } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Linking,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  getRecordingPermissionsAsync,
  requestRecordingPermissionsAsync,
} from 'expo-audio';
import * as ImagePicker from 'expo-image-picker';

import VoiceInputSheet from '@/components/VoiceInputSheet';
import { useAuth } from '@/utils/AuthContext';
import { analyzeBrainDumpWithClaude } from '@/utils/aiClient';
import { trackEvent, trackFeatureOpened } from '@/utils/analytics';
import {
  analyzeAttachmentForTasks,
  getFileSizeBucket,
  mapAttachmentResultToTaskDrafts,
  pickFile,
  pickImageFromCamera,
  pickImageFromGallery,
  validateAttachment,
} from '@/utils/attachmentDump';
import { extractTaskDrafts } from '@/utils/brainDump';
import { isPremium } from '@/utils/subscription';
import { createTasks } from '@/utils/taskManager';

const UI = {
  bg: '#030508',
  panel: 'rgba(18, 23, 33, 0.78)',
  panelSoft: 'rgba(255, 255, 255, 0.045)',
  border: 'rgba(255, 255, 255, 0.10)',
  borderBlue: 'rgba(78, 139, 255, 0.42)',
  text: '#F4F7FF',
  muted: 'rgba(244, 247, 255, 0.58)',
  faint: 'rgba(244, 247, 255, 0.34)',
  blue: '#4E8BFF',
  blue2: '#86B7FF',
  cta: '#EDF4FF',
};

const TYPE = {
  sans: Platform.select({ ios: 'System', android: 'sans-serif', default: 'Arial' }),
  medium: Platform.select({ ios: 'System', android: 'sans-serif-medium', default: 'Arial' }),
};

const MAX_DUMP_LENGTH = 2500;
const CATEGORIES = ['focus', 'routine', 'learning', 'health', 'personal'];
const IMPORTANCE = [
  { label: 'Low', value: 'kinda', difficulty: '1' },
  { label: 'Medium', value: 'a_lot', difficulty: '3' },
  { label: 'High', value: 'critical', difficulty: '5' },
];

function nowId() {
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function formatMeta(draft) {
  return [
    draft.category,
    draft.importance === 'critical' ? 'high' : draft.importance === 'a_lot' ? 'medium' : 'low',
    draft.estimated_minutes ? `${draft.estimated_minutes} min` : null,
    draft.preferred_time && draft.preferred_time !== 'anytime' ? draft.preferred_time : null,
    draft.due_date ? 'scheduled' : null,
  ]
    .filter(Boolean)
    .join('  ');
}

function emptyDraft() {
  return {
    id: `manual-${nowId()}`,
    selected: true,
    title: '',
    category: 'focus',
    importance: 'a_lot',
    difficulty: '3',
    estimated_minutes: null,
    preferred_time: 'anytime',
    due_date: null,
    due_time: null,
  };
}

export default function BrainDumpScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const inputRef = useRef(null);
  const { user } = useAuth();

  const [dumpText, setDumpText] = useState('');
  const [drafts, setDrafts] = useState([]);
  const [mode, setMode] = useState('input');
  const [isProcessing, setIsProcessing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [message, setMessage] = useState(null);
  const [premiumGate, setPremiumGate] = useState(null);
  const [showVoiceSheet, setShowVoiceSheet] = useState(false);
  const [showAttachmentSheet, setShowAttachmentSheet] = useState(false);
  const [selectedAttachment, setSelectedAttachment] = useState(null);
  const [isAnalyzingAttachment, setIsAnalyzingAttachment] = useState(false);
  const [attachmentEmptyState, setAttachmentEmptyState] = useState(false);
  const [permissionMessage, setPermissionMessage] = useState(null);
  const [draftSource, setDraftSource] = useState('brain_dump');
  const [attachmentDraftSource, setAttachmentDraftSource] = useState(null);

  const selectedCount = drafts.filter((draft) => draft.selected && draft.title.trim()).length;
  const rejectedCount = drafts.filter((draft) => !draft.selected || !draft.title.trim()).length;
  const canProcess = dumpText.trim().length > 0 && !isProcessing;
  const canSave = selectedCount > 0 && !isSaving;

  useEffect(() => {
    trackFeatureOpened('brain_dump');
  }, []);

  const stylesThemed = useMemo(
    () =>
      StyleSheet.create({
        root: {
          flex: 1,
          backgroundColor: UI.bg,
        },
        keyboard: {
          flex: 1,
        },
        content: {
          flexGrow: 1,
          paddingTop: Math.max(insets.top, 18) + 14,
          paddingBottom: Math.max(insets.bottom, 18) + 22,
          paddingHorizontal: 22,
        },
        header: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: 30,
        },
        wordmark: {
          fontFamily: TYPE.medium,
          fontSize: 13,
          fontWeight: '700',
          letterSpacing: 2.8,
          color: UI.text,
        },
        iconButton: {
          width: 36,
          height: 36,
          borderRadius: 18,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'rgba(255, 255, 255, 0.055)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        hero: {
          marginBottom: 18,
        },
        title: {
          fontFamily: TYPE.sans,
          fontSize: 30,
          lineHeight: 35,
          fontWeight: '500',
          color: UI.text,
          letterSpacing: 0,
        },
        subtext: {
          marginTop: 8,
          maxWidth: 285,
          fontFamily: TYPE.sans,
          fontSize: 13,
          lineHeight: 20,
          color: UI.muted,
        },
        dumpCard: {
          minHeight: mode === 'input' ? 166 : 112,
          borderRadius: 18,
          padding: 16,
          marginBottom: 14,
          backgroundColor: UI.panel,
          borderWidth: 1,
          borderColor: UI.border,
          shadowColor: UI.blue,
          shadowOpacity: 0.08,
          shadowRadius: 22,
          shadowOffset: { width: 0, height: 0 },
        },
        input: {
          flex: 1,
          minHeight: 104,
          padding: 0,
          textAlignVertical: 'top',
          fontFamily: TYPE.sans,
          fontSize: 17,
          lineHeight: 25,
          color: UI.text,
        },
        dumpFooter: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginTop: 14,
        },
        iconRow: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
        },
        softIcon: {
          width: 34,
          height: 34,
          borderRadius: 12,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'rgba(255, 255, 255, 0.045)',
        },
        premiumBackdrop: {
          flex: 1,
          justifyContent: 'flex-end',
          backgroundColor: 'rgba(0, 0, 0, 0.56)',
        },
        premiumSheet: {
          padding: 20,
          paddingBottom: Math.max(insets.bottom, 18) + 18,
          borderTopLeftRadius: 26,
          borderTopRightRadius: 26,
          backgroundColor: 'rgba(18, 23, 33, 0.96)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        premiumIcon: {
          width: 42,
          height: 42,
          borderRadius: 21,
          alignItems: 'center',
          justifyContent: 'center',
          marginBottom: 16,
          backgroundColor: 'rgba(78, 139, 255, 0.12)',
          borderWidth: 1,
          borderColor: UI.borderBlue,
        },
        premiumTitle: {
          fontFamily: TYPE.medium,
          fontSize: 21,
          fontWeight: '700',
          color: UI.text,
        },
        premiumCopy: {
          marginTop: 8,
          fontFamily: TYPE.sans,
          fontSize: 13,
          lineHeight: 19,
          color: UI.muted,
        },
        premiumActions: {
          flexDirection: 'row',
          gap: 10,
          marginTop: 18,
        },
        sheetTitle: {
          fontFamily: TYPE.medium,
          fontSize: 18,
          fontWeight: '700',
          color: UI.text,
          marginBottom: 8,
        },
        sheetCopy: {
          fontFamily: TYPE.sans,
          fontSize: 13,
          lineHeight: 19,
          color: UI.muted,
          marginBottom: 14,
        },
        sheetOption: {
          minHeight: 48,
          borderRadius: 15,
          borderWidth: 1,
          borderColor: UI.border,
          backgroundColor: 'rgba(255, 255, 255, 0.045)',
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
          paddingHorizontal: 14,
          marginBottom: 10,
        },
        sheetOptionText: {
          fontFamily: TYPE.medium,
          fontSize: 13,
          fontWeight: '600',
          color: UI.text,
        },
        previewImage: {
          width: '100%',
          height: 220,
          borderRadius: 16,
          marginBottom: 14,
          backgroundColor: 'rgba(255, 255, 255, 0.04)',
        },
        filePreview: {
          minHeight: 92,
          borderRadius: 16,
          borderWidth: 1,
          borderColor: UI.border,
          backgroundColor: 'rgba(255, 255, 255, 0.045)',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 16,
          marginBottom: 14,
        },
        fileName: {
          marginTop: 8,
          fontFamily: TYPE.medium,
          fontSize: 13,
          fontWeight: '600',
          color: UI.text,
          textAlign: 'center',
        },
        count: {
          fontFamily: TYPE.sans,
          fontSize: 10,
          color: UI.faint,
        },
        secondaryRow: {
          flexDirection: 'row',
          gap: 10,
          marginBottom: 16,
        },
        secondaryButton: {
          flex: 1,
          height: 44,
          borderRadius: 14,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'rgba(255, 255, 255, 0.04)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        secondaryText: {
          fontFamily: TYPE.medium,
          fontSize: 12,
          color: UI.text,
        },
        sectionHeader: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginTop: 4,
          marginBottom: 10,
        },
        sectionTitle: {
          fontFamily: TYPE.medium,
          fontSize: 12,
          fontWeight: '700',
          color: UI.text,
        },
        sectionLink: {
          fontFamily: TYPE.sans,
          fontSize: 11,
          color: UI.muted,
        },
        draftCard: {
          borderRadius: 16,
          padding: 12,
          marginBottom: 10,
          backgroundColor: UI.panelSoft,
          borderWidth: 1,
          borderColor: UI.border,
        },
        draftTop: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
        },
        check: {
          width: 24,
          height: 24,
          borderRadius: 12,
          alignItems: 'center',
          justifyContent: 'center',
          borderWidth: 1,
          borderColor: 'rgba(244, 247, 255, 0.22)',
          backgroundColor: 'rgba(255, 255, 255, 0.035)',
        },
        checkOn: {
          backgroundColor: UI.blue,
          borderColor: UI.blue2,
        },
        draftInput: {
          flex: 1,
          minHeight: 36,
          borderRadius: 10,
          paddingHorizontal: 10,
          paddingVertical: 7,
          fontFamily: TYPE.sans,
          fontSize: 14,
          color: UI.text,
          backgroundColor: 'rgba(255, 255, 255, 0.04)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        metaText: {
          marginTop: 8,
          fontFamily: TYPE.sans,
          fontSize: 10,
          lineHeight: 14,
          color: UI.faint,
        },
        pillRow: {
          flexDirection: 'row',
          flexWrap: 'wrap',
          gap: 6,
          marginTop: 10,
        },
        pill: {
          paddingHorizontal: 8,
          paddingVertical: 5,
          borderRadius: 999,
          backgroundColor: 'rgba(255, 255, 255, 0.035)',
          borderWidth: 1,
          borderColor: UI.border,
        },
        pillOn: {
          backgroundColor: 'rgba(78, 139, 255, 0.22)',
          borderColor: UI.borderBlue,
        },
        pillText: {
          fontFamily: TYPE.sans,
          fontSize: 9,
          color: UI.muted,
        },
        pillTextOn: {
          color: UI.text,
          fontWeight: '600',
        },
        emptyPanel: {
          padding: 16,
          borderRadius: 18,
          marginBottom: 14,
          backgroundColor: UI.panel,
          borderWidth: 1,
          borderColor: UI.border,
        },
        emptyText: {
          fontFamily: TYPE.sans,
          fontSize: 14,
          lineHeight: 20,
          color: UI.text,
          marginBottom: 12,
        },
        message: {
          minHeight: 18,
          marginBottom: 8,
          textAlign: 'center',
          fontFamily: TYPE.sans,
          fontSize: 11,
          color: UI.muted,
        },
        primary: {
          height: 54,
          borderRadius: 27,
          alignItems: 'center',
          justifyContent: 'center',
          marginTop: 'auto',
          backgroundColor: UI.cta,
          shadowColor: UI.blue,
          shadowOpacity: 0.22,
          shadowRadius: 18,
          shadowOffset: { width: 0, height: 8 },
        },
        primaryDisabled: {
          opacity: 0.45,
        },
        primaryContent: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
        },
        primaryText: {
          fontFamily: TYPE.medium,
          fontSize: 13,
          fontWeight: '700',
          color: '#08111F',
        },
      }),
    [insets, mode],
  );

  function updateDraft(id, patch) {
    setDrafts((items) => items.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }

  function removeDraft(id) {
    setDrafts((items) => items.filter((item) => item.id !== id));
  }

  function addManualDraft() {
    setDrafts((items) => [emptyDraft(), ...items]);
    setMode('review');
    setMessage(null);
    setAttachmentEmptyState(false);
  }

  async function processDump() {
    if (!canProcess) return;

    setIsProcessing(true);
    setMessage('Reading your dump...');

    try {
      let extracted = null;
      let usedAi = false;
      let nextMessage = null;
      const premium = await isPremium(user?.id);
      const network = await NetInfo.fetch().catch(() => ({ isConnected: false }));

      if (premium && network.isConnected) {
        if (__DEV__) {
          console.log('[brain-dump] AI path attempted', {
            premium,
            online: network.isConnected,
            textLength: dumpText.length,
          });
        }
        trackEvent('ai_brain_dump_started', {
          provider: 'anthropic',
          premium: true,
        });

        const aiResult = await analyzeBrainDumpWithClaude(dumpText, {
          userId: user?.id,
          isPremium: true,
        });

        if (aiResult.ok) {
          extracted = aiResult.tasks;
          usedAi = true;
          if (__DEV__) {
            console.log('[brain-dump] AI extraction succeeded', {
              fallbackUsed: false,
              taskCount: extracted.length,
            });
          }
          trackEvent('ai_brain_dump_completed', {
            provider: 'anthropic',
            task_count: extracted.length,
            fallback_used: false,
          });
        } else {
          trackEvent('ai_brain_dump_failed', {
            provider: 'anthropic',
            reason_type: aiResult.reasonType,
            fallback_used: true,
          });
          if (__DEV__) {
            console.log('[brain-dump] AI extraction failed; fallback used', {
              reasonType: aiResult.reasonType,
            });
          }
          nextMessage = "AI extraction isn't available right now. I used the basic parser instead.";
        }
      }

      if (!extracted) {
        extracted = extractTaskDrafts(dumpText);
        if (__DEV__) {
          console.log('[brain-dump] basic parser result', {
            fallbackUsed: true,
            taskCount: extracted.length,
          });
        }
        trackEvent('brain_dump_processed', {
          task_count: extracted.length,
          used_ai: false,
          used_voice: false,
        });
      }

      setDrafts(extracted);
      setDraftSource('brain_dump');
      setAttachmentDraftSource(null);
      setMode('review');
      setMessage(nextMessage);
      setAttachmentEmptyState(false);
      if (usedAi) {
        trackEvent('brain_dump_processed', {
          task_count: extracted.length,
          used_ai: true,
          used_voice: false,
        });
      }
    } catch (error) {
      if (__DEV__) {
        console.warn('[brain-dump] process failed:', error?.message ?? error);
      }
      setMessage('Could not process that yet. Your dump is still here.');
    } finally {
      setIsProcessing(false);
    }
  }

  async function openVoiceDump() {
    setPermissionMessage(null);
    const premium = await isPremium(user?.id);
    if (!premium) {
      trackEvent('brain_dump_voice_gate_shown', {
        trigger_reason: 'mic_button',
        premium_required: true,
      });
      trackEvent('premium_feature_blocked', {
        feature: 'voice_dump',
      });
      setPremiumGate({
        icon: 'microphone',
        title: 'Voice Dump is a premium feature.',
        copy: 'Speak freely and let DROME turn it into tasks.',
        triggerReason: 'voice_dump',
      });
      return;
    }

    try {
      const currentPermission = await getRecordingPermissionsAsync();
      const permission = currentPermission.granted
        ? currentPermission
        : await requestRecordingPermissionsAsync();

      if (!permission.granted) {
        setPermissionMessage('Microphone access is needed for Voice Dump.');
        return;
      }

      trackEvent('brain_dump_voice_opened', {
        premium_required: true,
      });
      setShowVoiceSheet(true);
    } catch (error) {
      if (__DEV__) {
        console.warn('[brain-dump] voice permission failed:', error?.message ?? error);
      }
      setPermissionMessage('Microphone access is needed for Voice Dump.');
    }
  }

  async function ensureAttachmentPremium() {
    const premium = await isPremium(user?.id);
    if (premium) {
      return true;
    }

    trackEvent('premium_feature_blocked', {
      feature: 'attachment_dump',
    });
    setPremiumGate({
      icon: 'paperclip',
      title: 'Attachment Dump is a premium feature.',
      copy: 'Turn screenshots, photos, and files into clear next steps.',
      triggerReason: 'attachment_dump',
    });
    return false;
  }

  async function openCameraDump() {
    setPermissionMessage(null);
    setMessage(null);
    if (!(await ensureAttachmentPremium())) {
      return;
    }

    trackEvent('attachment_dump_started', { source: 'camera' });
    const currentPermission = await ImagePicker.getCameraPermissionsAsync();
    const permission = currentPermission.granted
      ? currentPermission
      : await ImagePicker.requestCameraPermissionsAsync();

    if (!permission.granted) {
      trackEvent('attachment_dump_permission_denied', { source: 'camera' });
      setPermissionMessage('Camera access is needed to capture a dump.');
      return;
    }

    const result = await pickImageFromCamera();
    if (!result.cancelled && result.file) {
      handleAttachmentSelected(result.file);
    }
  }

  async function openAttachmentOptions() {
    setPermissionMessage(null);
    setMessage(null);
    if (await ensureAttachmentPremium()) {
      setShowAttachmentSheet(true);
    }
  }

  async function chooseGalleryAttachment() {
    setShowAttachmentSheet(false);
    trackEvent('attachment_dump_started', { source: 'gallery' });

    const currentPermission = await ImagePicker.getMediaLibraryPermissionsAsync();
    const permission = currentPermission.granted
      ? currentPermission
      : await ImagePicker.requestMediaLibraryPermissionsAsync();

    if (!permission.granted) {
      trackEvent('attachment_dump_permission_denied', { source: 'gallery' });
      setPermissionMessage('Photo access is needed to choose a dump.');
      return;
    }

    const result = await pickImageFromGallery();
    if (!result.cancelled && result.file) {
      handleAttachmentSelected(result.file);
    }
  }

  async function chooseFileAttachment() {
    setShowAttachmentSheet(false);
    trackEvent('attachment_dump_started', { source: 'file' });

    const result = await pickFile();
    if (!result.cancelled && result.file) {
      handleAttachmentSelected(result.file);
    }
  }

  function handleAttachmentSelected(file) {
    const validation = validateAttachment(file);
    if (!validation.ok) {
      setMessage(validation.message);
      trackEvent('attachment_dump_failed', {
        source: file?.source ?? 'file',
        reason_type: validation.reasonType,
      });
      return;
    }

    setSelectedAttachment(validation.file);
    trackEvent('attachment_dump_selected', {
      source: validation.file.source,
      file_type: validation.file.mimeType,
      file_size_bucket: getFileSizeBucket(validation.file.size),
    });
  }

  async function analyzeSelectedAttachment() {
    if (!selectedAttachment || isAnalyzingAttachment) {
      return;
    }

    setIsAnalyzingAttachment(true);
    setMessage(null);
    trackEvent('attachment_dump_analyze_started', {
      source: selectedAttachment.source,
      file_type: selectedAttachment.mimeType,
    });

    try {
      const result = await analyzeAttachmentForTasks(selectedAttachment, user?.id);
      if (!result.ok) {
        setSelectedAttachment(null);
        setMessage(result.message);
        trackEvent('attachment_dump_failed', {
          source: selectedAttachment.source,
          reason_type: result.reasonType,
        });
        return;
      }

      const extracted = mapAttachmentResultToTaskDrafts(result.result);
      trackEvent('attachment_dump_analyze_completed', {
        source: selectedAttachment.source,
        file_type: selectedAttachment.mimeType,
        can_extract_tasks: result.result?.can_extract_tasks === true,
        task_count: extracted.length,
      });

      setSelectedAttachment(null);
      setDrafts(extracted);
      setDraftSource('attachment_dump');
      setAttachmentDraftSource(selectedAttachment.source);
      setMode('review');
      setAttachmentEmptyState(extracted.length === 0);
      setMessage(null);
    } finally {
      setIsAnalyzingAttachment(false);
    }
  }

  async function saveAcceptedTasks() {
    if (!user?.id) {
      setMessage('Sign in again to add tasks.');
      return;
    }

    const accepted = drafts
      .filter((draft) => draft.selected && draft.title.trim())
      .map((draft) => ({
        title: draft.title.trim(),
        category: draft.category,
        importance: draft.importance,
        difficulty: draft.difficulty,
        type: draft.estimated_minutes ? `estimate_${draft.estimated_minutes}` : null,
        estimated_minutes: draft.estimated_minutes ?? null,
        preferred_time: draft.preferred_time ?? 'anytime',
        due_date: draft.due_date ?? null,
        due_time: draft.due_time ?? null,
        source: draftSource,
        status: 'active',
        is_actionable: true,
      }));

    if (accepted.length === 0) {
      setMessage('Choose at least one task to add.');
      return;
    }

    setIsSaving(true);
    setMessage(null);

    try {
      await createTasks(user.id, accepted);
      const network = await NetInfo.fetch().catch(() => ({ isConnected: false }));
      if (draftSource === 'attachment_dump') {
        trackEvent('attachment_dump_submitted', {
          source: attachmentDraftSource ?? 'file',
          accepted_count: accepted.length,
          rejected_count: rejectedCount,
        });
      } else {
        trackEvent('brain_dump_submitted', {
          task_count: drafts.length,
          accepted_count: accepted.length,
          rejected_count: rejectedCount,
          used_ai: false,
          used_voice: false,
        });
      }
      if (network.isConnected) {
        router.replace('/(app)');
      } else {
        setMessage("Saved on this device. Will sync when you're online.");
        setTimeout(() => router.replace('/(app)'), 700);
      }
    } catch (error) {
      if (__DEV__) {
        console.warn('[brain-dump] save failed:', error?.message ?? error);
      }
      setMessage('Could not save on this device. Try again.');
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <KeyboardAvoidingView
      style={stylesThemed.root}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        contentContainerStyle={stylesThemed.content}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}>
        <View style={stylesThemed.header}>
          <Text style={stylesThemed.wordmark}>DROME</Text>
          <Pressable
            accessibilityLabel="Close brain dump"
            hitSlop={12}
            style={stylesThemed.iconButton}
            onPress={() => router.back()}>
            <Feather name="x" size={18} color={UI.text} />
          </Pressable>
        </View>

        <View style={stylesThemed.hero}>
          <Text style={stylesThemed.title}>Dump it all.{'\n'}DROME will organize it.</Text>
          <Text style={stylesThemed.subtext}>
            Dump everything. DROME will pull out the next steps.
          </Text>
        </View>

        <View style={stylesThemed.dumpCard}>
          <TextInput
            ref={inputRef}
            value={dumpText}
            onChangeText={(value) => setDumpText(value.slice(0, MAX_DUMP_LENGTH))}
            placeholder="Type tasks, reminders, worries, ideas - no need to organize it."
            placeholderTextColor="rgba(244, 247, 255, 0.36)"
            multiline
            editable={!isProcessing && !isSaving}
            style={stylesThemed.input}
          />
          <View style={stylesThemed.dumpFooter}>
            <View style={stylesThemed.iconRow}>
              <Pressable
                accessibilityLabel="Voice Dump"
                style={stylesThemed.softIcon}
                onPress={openVoiceDump}
                disabled={isProcessing || isSaving}>
                <Feather name="mic" size={15} color={UI.muted} />
              </Pressable>
              <Pressable
                accessibilityLabel="Camera Dump"
                style={stylesThemed.softIcon}
                onPress={openCameraDump}
                disabled={isProcessing || isSaving}>
                <Feather name="camera" size={15} color={UI.muted} />
              </Pressable>
              <Pressable
                accessibilityLabel="Attachment Dump"
                style={stylesThemed.softIcon}
                onPress={openAttachmentOptions}
                disabled={isProcessing || isSaving}>
                <Feather name="paperclip" size={15} color={UI.muted} />
              </Pressable>
            </View>
            <Text style={stylesThemed.count}>
              {dumpText.length}/{MAX_DUMP_LENGTH}
            </Text>
          </View>
        </View>

        <View style={stylesThemed.secondaryRow}>
          <Pressable
            style={stylesThemed.secondaryButton}
            onPress={() => {
              setDumpText('');
              setDrafts([]);
              setDraftSource('brain_dump');
              setAttachmentDraftSource(null);
              setAttachmentEmptyState(false);
              setMode('input');
              setMessage(null);
              inputRef.current?.focus();
            }}
            disabled={isProcessing || isSaving}>
            <Text style={stylesThemed.secondaryText}>Clear</Text>
          </Pressable>
          {mode === 'review' ? (
            <Pressable
              style={stylesThemed.secondaryButton}
              onPress={() => {
                setMode('input');
                setMessage(null);
              }}
              disabled={isProcessing || isSaving}>
              <Text style={stylesThemed.secondaryText}>Edit dump</Text>
            </Pressable>
          ) : null}
        </View>

        {mode === 'review' ? (
          drafts.length > 0 ? (
            <>
              <View style={stylesThemed.sectionHeader}>
                <Text style={stylesThemed.sectionTitle}>{selectedCount} tasks ready</Text>
                <Pressable hitSlop={8} onPress={addManualDraft}>
                  <Text style={stylesThemed.sectionLink}>Add one</Text>
                </Pressable>
              </View>
              {drafts.map((draft) => (
                <View key={draft.id} style={stylesThemed.draftCard}>
                  <View style={stylesThemed.draftTop}>
                    <Pressable
                      accessibilityLabel={draft.selected ? 'Unselect task' : 'Select task'}
                      style={[stylesThemed.check, draft.selected && stylesThemed.checkOn]}
                      onPress={() => updateDraft(draft.id, { selected: !draft.selected })}>
                      {draft.selected ? <Feather name="check" size={13} color="#FFFFFF" /> : null}
                    </Pressable>
                    <TextInput
                      value={draft.title}
                      onChangeText={(title) => updateDraft(draft.id, { title })}
                      placeholder="Task title"
                      placeholderTextColor={UI.faint}
                      style={stylesThemed.draftInput}
                    />
                    <Pressable hitSlop={10} onPress={() => removeDraft(draft.id)}>
                      <Feather name="trash-2" size={16} color={UI.muted} />
                    </Pressable>
                  </View>
                  <Text style={stylesThemed.metaText}>{formatMeta(draft)}</Text>
                  <View style={stylesThemed.pillRow}>
                    {CATEGORIES.map((category) => {
                      const active = draft.category === category;
                      return (
                        <Pressable
                          key={category}
                          style={[stylesThemed.pill, active && stylesThemed.pillOn]}
                          onPress={() => updateDraft(draft.id, { category })}>
                          <Text style={[stylesThemed.pillText, active && stylesThemed.pillTextOn]}>
                            {category}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                  <View style={stylesThemed.pillRow}>
                    {IMPORTANCE.map((item) => {
                      const active = draft.importance === item.value;
                      return (
                        <Pressable
                          key={item.value}
                          style={[stylesThemed.pill, active && stylesThemed.pillOn]}
                          onPress={() =>
                            updateDraft(draft.id, {
                              importance: item.value,
                              difficulty: item.difficulty,
                            })
                          }>
                          <Text style={[stylesThemed.pillText, active && stylesThemed.pillTextOn]}>
                            {item.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              ))}
            </>
          ) : (
            <View style={stylesThemed.emptyPanel}>
              <Text style={stylesThemed.emptyText}>
                {attachmentEmptyState
                  ? "I couldn't find a clear task in this."
                  : "I couldn't find a clear task yet."}
              </Text>
              {attachmentEmptyState ? (
                <Text style={[stylesThemed.metaText, { marginBottom: 12 }]}>
                  Try a screenshot, note, timetable, assignment brief, or list with clear actions.
                </Text>
              ) : null}
              <View style={stylesThemed.secondaryRow}>
                <Pressable style={stylesThemed.secondaryButton} onPress={addManualDraft}>
                  <Text style={stylesThemed.secondaryText}>Add one manually</Text>
                </Pressable>
                <Pressable
                  style={stylesThemed.secondaryButton}
                  onPress={() => {
                    if (attachmentEmptyState) {
                      setShowAttachmentSheet(true);
                    } else {
                      setMode('input');
                    }
                  }}>
                  <Text style={stylesThemed.secondaryText}>
                    {attachmentEmptyState ? 'Try another file' : 'Edit dump'}
                  </Text>
                </Pressable>
                {attachmentEmptyState ? (
                  <Pressable style={stylesThemed.secondaryButton} onPress={() => setMode('input')}>
                    <Text style={stylesThemed.secondaryText}>Type it instead</Text>
                  </Pressable>
                ) : null}
              </View>
            </View>
          )
        ) : null}

        <Text style={stylesThemed.message}>{message ?? ' '}</Text>
        {permissionMessage ? (
          <View style={stylesThemed.emptyPanel}>
            <Text style={stylesThemed.emptyText}>{permissionMessage}</Text>
            <Pressable style={stylesThemed.secondaryButton} onPress={() => Linking.openSettings?.()}>
              <Text style={stylesThemed.secondaryText}>Open Settings</Text>
            </Pressable>
          </View>
        ) : null}

        <Pressable
          style={[
            stylesThemed.primary,
            (mode === 'review' ? !canSave : !canProcess) && stylesThemed.primaryDisabled,
          ]}
          onPress={mode === 'review' ? saveAcceptedTasks : processDump}
          disabled={mode === 'review' ? !canSave : !canProcess}>
          {isProcessing || isSaving ? (
            <View style={stylesThemed.primaryContent}>
              <ActivityIndicator color="#08111F" />
              <Text style={stylesThemed.primaryText}>
                {isProcessing ? 'Reading your dump...' : 'Adding tasks...'}
              </Text>
            </View>
          ) : (
            <View style={stylesThemed.primaryContent}>
              <Text style={stylesThemed.primaryText}>
                {mode === 'review' ? `Add ${selectedCount} tasks to DROME` : 'Process dump'}
              </Text>
              <MaterialCommunityIcons name="creation" size={18} color="#08111F" />
            </View>
          )}
        </Pressable>
      </ScrollView>
      <Modal
        animationType="slide"
        transparent
        visible={showAttachmentSheet}
        onRequestClose={() => setShowAttachmentSheet(false)}>
        <View style={stylesThemed.premiumBackdrop}>
          <View style={stylesThemed.premiumSheet}>
            <Text style={stylesThemed.sheetTitle}>Attachment Dump</Text>
            <Text style={stylesThemed.sheetCopy}>
              Choose a photo, screenshot, or file for DROME to analyze.
            </Text>
            <Pressable style={stylesThemed.sheetOption} onPress={chooseGalleryAttachment}>
              <Feather name="image" size={16} color={UI.blue2} />
              <Text style={stylesThemed.sheetOptionText}>Choose photo</Text>
            </Pressable>
            <Pressable style={stylesThemed.sheetOption} onPress={chooseFileAttachment}>
              <Feather name="paperclip" size={16} color={UI.blue2} />
              <Text style={stylesThemed.sheetOptionText}>Choose file</Text>
            </Pressable>
            <Pressable
              style={stylesThemed.secondaryButton}
              onPress={() => setShowAttachmentSheet(false)}>
              <Text style={stylesThemed.secondaryText}>Cancel</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
      <Modal
        animationType="slide"
        transparent
        visible={Boolean(selectedAttachment)}
        onRequestClose={() => setSelectedAttachment(null)}>
        <View style={stylesThemed.premiumBackdrop}>
          <View style={stylesThemed.premiumSheet}>
            <Text style={stylesThemed.sheetTitle}>Ready to analyze?</Text>
            {selectedAttachment?.type === 'image' ? (
              <Image
                source={{ uri: selectedAttachment.uri }}
                resizeMode="cover"
                style={stylesThemed.previewImage}
              />
            ) : (
              <View style={stylesThemed.filePreview}>
                <Feather name="file-text" size={24} color={UI.blue2} />
                <Text style={stylesThemed.fileName}>{selectedAttachment?.name}</Text>
              </View>
            )}
            <View style={stylesThemed.premiumActions}>
              <Pressable
                style={stylesThemed.secondaryButton}
                disabled={isAnalyzingAttachment}
                onPress={() => {
                  if (selectedAttachment?.source === 'camera') {
                    setSelectedAttachment(null);
                    void openCameraDump();
                  } else {
                    setSelectedAttachment(null);
                  }
                }}>
                <Text style={stylesThemed.secondaryText}>
                  {selectedAttachment?.source === 'camera' ? 'Retake' : 'Cancel'}
                </Text>
              </Pressable>
              <Pressable
                style={[stylesThemed.secondaryButton, { backgroundColor: UI.cta }]}
                disabled={isAnalyzingAttachment}
                onPress={analyzeSelectedAttachment}>
                {isAnalyzingAttachment ? (
                  <ActivityIndicator color="#08111F" />
                ) : (
                  <Text style={[stylesThemed.secondaryText, { color: '#08111F' }]}>Analyze</Text>
                )}
              </Pressable>
            </View>
            {selectedAttachment?.source === 'camera' ? (
              <Pressable
                style={[stylesThemed.secondaryButton, { marginTop: 10 }]}
                disabled={isAnalyzingAttachment}
                onPress={() => setSelectedAttachment(null)}>
                <Text style={stylesThemed.secondaryText}>Cancel</Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      </Modal>
      <Modal
        animationType="slide"
        transparent
        visible={Boolean(premiumGate)}
        onRequestClose={() => setPremiumGate(null)}>
        <View style={stylesThemed.premiumBackdrop}>
          <View style={stylesThemed.premiumSheet}>
            <View style={stylesThemed.premiumIcon}>
              <MaterialCommunityIcons
                name={premiumGate?.icon ?? 'star-four-points'}
                size={20}
                color={UI.blue2}
              />
            </View>
            <Text style={stylesThemed.premiumTitle}>{premiumGate?.title}</Text>
            <Text style={stylesThemed.premiumCopy}>{premiumGate?.copy}</Text>
            <View style={stylesThemed.premiumActions}>
              <Pressable
                style={stylesThemed.secondaryButton}
                onPress={() => setPremiumGate(null)}>
                <Text style={stylesThemed.secondaryText}>Maybe later</Text>
              </Pressable>
              <Pressable
                style={[stylesThemed.secondaryButton, { backgroundColor: UI.cta }]}
                onPress={() => {
                  const triggerReason = premiumGate?.triggerReason ?? 'premium_feature';
                  setPremiumGate(null);
                  router.push({ pathname: '/paywall', params: { trigger_reason: triggerReason } });
                }}>
                <Text style={[stylesThemed.secondaryText, { color: '#08111F' }]}>Upgrade</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
      <VoiceInputSheet
        visible={showVoiceSheet}
        onClose={() => setShowVoiceSheet(false)}
        onUseTranscript={(transcript) => {
          setDumpText((current) => `${current}${current.trim() ? '\n' : ''}${transcript}`.slice(0, MAX_DUMP_LENGTH));
          setMode('input');
        }}
      />
    </KeyboardAvoidingView>
  );
}
