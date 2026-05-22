import { Feather } from '@expo/vector-icons';
import {
  RecordingPresets,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
} from 'expo-audio';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import AudioWaveform from '@/components/AudioWaveform';
import { trackEvent } from '@/utils/analytics';
import { transcribeVoiceDump } from '@/utils/voiceInput';

const UI = {
  bg: '#030508',
  panel: 'rgba(18, 23, 33, 0.94)',
  border: 'rgba(255, 255, 255, 0.10)',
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

function formatDuration(milliseconds) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

const RECORDING_OPTIONS = {
  ...RecordingPresets.LOW_QUALITY,
  isMeteringEnabled: true,
};

const WAVEFORM_BAR_COUNT = 18;

function normalizeMetering(metering) {
  if (typeof metering !== 'number' || Number.isNaN(metering)) {
    return null;
  }

  if (metering <= 0 && metering >= -160) {
    return Math.max(0.04, Math.min(1, (metering + 58) / 48));
  }

  return Math.max(0.04, Math.min(1, metering));
}

function durationBucket(seconds) {
  if (seconds < 10) return 'under_10s';
  if (seconds < 30) return '10_29s';
  if (seconds < 60) return '30_59s';
  if (seconds <= 120) return '60_120s';
  return 'over_120s';
}

function transcriptLengthBucket(text) {
  const length = String(text ?? '').length;
  if (length < 40) return 'short';
  if (length < 180) return 'medium';
  return 'long';
}

export default function VoiceInputSheet({ visible, userId, isPremiumUser = false, onClose, onUseTranscript }) {
  const recorder = useAudioRecorder(RECORDING_OPTIONS);
  const recorderState = useAudioRecorderState(recorder, 180);
  const [isStarting, setIsStarting] = useState(false);
  const [isStopping, setIsStopping] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [audioUri, setAudioUri] = useState(null);
  const [transcript, setTranscript] = useState('');
  const [statusMessage, setStatusMessage] = useState(null);
  const [stoppedDurationSeconds, setStoppedDurationSeconds] = useState(0);
  const [waveformLevels, setWaveformLevels] = useState(() => Array(WAVEFORM_BAR_COUNT).fill(0.04));
  const [meteringUnavailable, setMeteringUnavailable] = useState(false);
  const startTimeRef = useRef(null);
  const isMountedRef = useRef(false);
  const isCleaningUpRef = useRef(false);
  const visibleRef = useRef(visible);
  const cleanupRecordingRef = useRef(null);
  const meteringIntervalRef = useRef(null);
  const fallbackWarnedRef = useRef(false);

  const safeSetState = useCallback((setter, value) => {
    if (isMountedRef.current) {
      setter(value);
    }
  }, []);

  const warnIgnoredCleanupError = useCallback((error) => {
    if (__DEV__) {
      console.warn('[voice] ignored cleanup error', error?.message ?? error);
    }
  }, []);

  const clearMeteringInterval = useCallback(() => {
    if (meteringIntervalRef.current) {
      clearInterval(meteringIntervalRef.current);
      meteringIntervalRef.current = null;
    }
  }, []);

  const getRecorderIsRecording = useCallback(() => {
    try {
      return Boolean(recorder?.isRecording || recorderState?.isRecording);
    } catch (error) {
      warnIgnoredCleanupError(error);
      return Boolean(recorderState?.isRecording);
    }
  }, [recorder, recorderState?.isRecording, warnIgnoredCleanupError]);

  const getRecorderUri = useCallback(() => {
    try {
      return recorder?.uri ?? null;
    } catch (error) {
      warnIgnoredCleanupError(error);
      return null;
    }
  }, [recorder, warnIgnoredCleanupError]);

  const isRecording = visible ? Boolean(recorderState?.isRecording) : false;
  const durationMillis = recorderState?.durationMillis ?? 0;
  const durationSeconds = Math.max(0, Math.round(durationMillis / 1000));

  const pushWaveformLevel = useCallback((level) => {
    safeSetState(setWaveformLevels, (current) => {
      const next = Array.isArray(current) ? current.slice(1) : [];
      next.push(level);
      return next.slice(-WAVEFORM_BAR_COUNT);
    });
  }, [safeSetState]);

  const startMetering = useCallback(() => {
    clearMeteringInterval();
    fallbackWarnedRef.current = false;
    safeSetState(setMeteringUnavailable, false);
    safeSetState(setWaveformLevels, Array(WAVEFORM_BAR_COUNT).fill(0.04));

    let pollsWithoutMetering = 0;
    meteringIntervalRef.current = setInterval(() => {
      if (!isMountedRef.current || !visibleRef.current || !recorder) {
        clearMeteringInterval();
        return;
      }

      let status = null;
      try {
        status = recorder.getStatus?.();
      } catch (error) {
        warnIgnoredCleanupError(error);
        clearMeteringInterval();
        return;
      }

      if (!status?.isRecording) {
        pushWaveformLevel(0.04);
        return;
      }

      const normalized = normalizeMetering(status.metering);
      if (normalized === null) {
        pollsWithoutMetering += 1;
        if (pollsWithoutMetering >= 6 && !fallbackWarnedRef.current) {
          fallbackWarnedRef.current = true;
          safeSetState(setMeteringUnavailable, true);
          if (__DEV__) {
            console.warn('[voice] real metering unavailable, using fallback waveform');
          }
        }
        return;
      }

      safeSetState(setMeteringUnavailable, false);
      pollsWithoutMetering = 0;
      pushWaveformLevel(normalized);
    }, 110);
  }, [clearMeteringInterval, pushWaveformLevel, recorder, safeSetState, warnIgnoredCleanupError]);

  const cleanupRecording = useCallback(async () => {
    if (isCleaningUpRef.current) {
      return;
    }

    isCleaningUpRef.current = true;
    clearMeteringInterval();
    try {
      if (getRecorderIsRecording()) {
        await recorder?.stop?.();
      }
    } catch (error) {
      warnIgnoredCleanupError(error);
    } finally {
      startTimeRef.current = null;
      isCleaningUpRef.current = false;
      safeSetState(setMeteringUnavailable, false);
      safeSetState(setWaveformLevels, Array(WAVEFORM_BAR_COUNT).fill(0.04));
    }
  }, [clearMeteringInterval, getRecorderIsRecording, recorder, safeSetState, warnIgnoredCleanupError]);

  const stopRecording = useCallback(async () => {
    if (!isMountedRef.current || isCleaningUpRef.current || !getRecorderIsRecording()) {
      return;
    }

    safeSetState(setIsStopping, true);
    clearMeteringInterval();
    try {
      await recorder.stop();
      const nextUri = getRecorderUri();
      const stoppedSeconds = Math.max(0, Math.round(durationSeconds));
      safeSetState(setAudioUri, nextUri);
      safeSetState(setStoppedDurationSeconds, stoppedSeconds);
      safeSetState(
        setStatusMessage,
        nextUri ? null : "I couldn't read this recording. Try recording again.",
      );
      trackEvent('voice_dump_recording_stopped', {
        duration_bucket: durationBucket(stoppedSeconds),
      });
      trackEvent('brain_dump_voice_recording_stopped', {
        duration_seconds: durationSeconds,
      });
    } catch (error) {
      if (__DEV__) {
        console.warn('[voice-dump] stop failed:', error?.message ?? error);
      }
      safeSetState(setStatusMessage, 'Could not stop recording cleanly. Try again.');
    } finally {
      safeSetState(setIsStopping, false);
      startTimeRef.current = null;
      safeSetState(setMeteringUnavailable, false);
      safeSetState(setWaveformLevels, Array(WAVEFORM_BAR_COUNT).fill(0.04));
    }
  }, [clearMeteringInterval, durationSeconds, getRecorderIsRecording, getRecorderUri, recorder, safeSetState]);

  const startRecording = useCallback(async () => {
    if (!isMountedRef.current || isStarting || isRecording || isCleaningUpRef.current) {
      return;
    }

    safeSetState(setIsStarting, true);
    safeSetState(setStatusMessage, null);
    safeSetState(setTranscript, '');
    safeSetState(setAudioUri, null);
    safeSetState(setStoppedDurationSeconds, 0);

    try {
      await setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true,
      });
      if (!isMountedRef.current || !visibleRef.current) {
        return;
      }
      await recorder.prepareToRecordAsync(RECORDING_OPTIONS);
      if (!isMountedRef.current || !visibleRef.current) {
        return;
      }
      recorder.record();
      startTimeRef.current = Date.now();
      startMetering();
      trackEvent('voice_dump_started', {
        source: 'brain_dump',
      });
      trackEvent('brain_dump_voice_recording_started');
    } catch (error) {
      if (__DEV__) {
        console.warn('[voice-dump] start failed:', error?.message ?? error);
      }
      safeSetState(setStatusMessage, 'Could not start Voice Dump. Try again.');
    } finally {
      safeSetState(setIsStarting, false);
    }
  }, [isRecording, isStarting, recorder, safeSetState, startMetering]);

  const closeSheet = useCallback(async () => {
    await cleanupRecording();
    onClose?.();
  }, [cleanupRecording, onClose]);

  const useRecording = useCallback(async () => {
    if (!audioUri || isTranscribing) {
      return;
    }

    if (stoppedDurationSeconds > 120) {
      safeSetState(setStatusMessage, 'Keep Voice Dumps under 2 minutes for now.');
      trackEvent('voice_dump_transcription_failed', {
        reason_type: 'audio_too_long',
        duration_bucket: durationBucket(stoppedDurationSeconds),
      });
      return;
    }

    if (stoppedDurationSeconds > 0 && stoppedDurationSeconds < 2) {
      safeSetState(setStatusMessage, 'That recording was too short.');
      trackEvent('voice_dump_transcription_failed', {
        reason_type: 'too_short',
        duration_bucket: durationBucket(stoppedDurationSeconds),
      });
      return;
    }

    safeSetState(setIsTranscribing, true);
    safeSetState(setStatusMessage, 'Transcribing...');
    trackEvent('voice_dump_transcription_started', {
      duration_bucket: durationBucket(stoppedDurationSeconds),
    });

    const result = await transcribeVoiceDump(audioUri, {
      userId,
      isPremium: isPremiumUser,
      durationSeconds: stoppedDurationSeconds,
    });
    if (!isMountedRef.current || !visibleRef.current) {
      return;
    }

    safeSetState(setIsTranscribing, false);
    if (!result.ok) {
      safeSetState(setStatusMessage, result.message);
      trackEvent('voice_dump_transcription_failed', {
        reason_type: result.reasonType ?? 'unknown',
        duration_bucket: durationBucket(stoppedDurationSeconds),
      });
      return;
    }

    safeSetState(setTranscript, result.transcript);
    safeSetState(setStatusMessage, null);
    trackEvent('voice_dump_transcription_completed', {
      duration_bucket: durationBucket(stoppedDurationSeconds),
      transcript_length_bucket: transcriptLengthBucket(result.transcript),
    });
    onUseTranscript?.(result.transcript, {
      durationSeconds: stoppedDurationSeconds,
    });
    onClose?.();
  }, [audioUri, isPremiumUser, isTranscribing, onClose, onUseTranscript, safeSetState, stoppedDurationSeconds, userId]);

  useEffect(() => {
    cleanupRecordingRef.current = cleanupRecording;
  }, [cleanupRecording]);

  useEffect(() => {
    visibleRef.current = visible;
    if (visible) {
      safeSetState(setStatusMessage, null);
      safeSetState(setTranscript, '');
      safeSetState(setAudioUri, null);
      safeSetState(setStoppedDurationSeconds, 0);
      safeSetState(setIsTranscribing, false);
    } else {
      clearMeteringInterval();
      void cleanupRecording();
    }
  }, [clearMeteringInterval, cleanupRecording, safeSetState, visible]);

  useEffect(
    () => {
      isMountedRef.current = true;

      return () => {
        isMountedRef.current = false;
        visibleRef.current = false;
        clearMeteringInterval();
        void cleanupRecordingRef.current?.();
      };
    },
    [clearMeteringInterval],
  );

  const hasRecording = Boolean(audioUri);
  const meteringLevel = normalizeMetering(recorderState?.metering);
  const sheetTitle = useMemo(() => (isTranscribing ? 'Transcribing...' : isRecording ? 'Listening...' : 'Voice Dump'), [isRecording, isTranscribing]);

  return (
    <Modal animationType="slide" transparent visible={visible} onRequestClose={closeSheet}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <View>
              <Text style={styles.title}>{sheetTitle}</Text>
              <Text style={styles.subtitle}>Speak freely. DROME will turn it into tasks.</Text>
            </View>
            <Pressable accessibilityLabel="Close Voice Dump" hitSlop={10} onPress={closeSheet} style={styles.iconButton}>
              <Feather name="x" size={18} color={UI.text} />
            </Pressable>
          </View>

          <AudioWaveform
            isRecording={isRecording}
            level={meteringLevel}
            levels={meteringUnavailable ? null : waveformLevels}
          />
          <Text style={styles.timer}>{formatDuration(durationMillis)}</Text>
          <Text style={styles.helper}>
            {audioUri ? 'Recording ready. Use it when you want DROME to transcribe it.' : 'Audio is only sent when you tap Use recording.'}
          </Text>

          {statusMessage ? <Text style={styles.status}>{statusMessage}</Text> : null}

          <View style={styles.transcriptBox}>
            <Text style={styles.transcriptLabel}>Transcript</Text>
            <Text style={styles.transcriptText}>
              {transcript || (audioUri ? 'Tap Use recording to transcribe.' : 'Stop a recording to transcribe it.')}
            </Text>
          </View>

          <View style={styles.controls}>
            <Pressable style={styles.secondaryButton} onPress={closeSheet} disabled={isStarting || isStopping || isTranscribing}>
              <Text style={styles.secondaryText}>Cancel</Text>
            </Pressable>
            {isRecording ? (
              <Pressable style={styles.primaryButton} onPress={stopRecording} disabled={isStopping || isTranscribing}>
                {isStopping ? (
                  <ActivityIndicator color="#08111F" />
                ) : (
                  <Text style={styles.primaryText}>Stop</Text>
                )}
              </Pressable>
            ) : (
              <Pressable style={styles.primaryButton} onPress={startRecording} disabled={isStarting || isTranscribing}>
                {isStarting ? (
                  <ActivityIndicator color="#08111F" />
                ) : (
                  <Text style={styles.primaryText}>{audioUri ? 'Record again' : 'Record'}</Text>
                )}
              </Pressable>
            )}
          </View>

          <Pressable
            style={[styles.useButton, (!hasRecording || isRecording || isTranscribing) && styles.disabledButton]}
            disabled={!hasRecording || isRecording || isTranscribing}
            onPress={useRecording}>
            {isTranscribing ? (
              <ActivityIndicator color={UI.blue2} />
            ) : (
              <Text style={styles.useText}>Use recording</Text>
            )}
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0, 0, 0, 0.56)',
  },
  sheet: {
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 22,
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    backgroundColor: UI.panel,
    borderWidth: 1,
    borderColor: UI.border,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 16,
    marginBottom: 18,
  },
  title: {
    fontFamily: TYPE.medium,
    fontSize: 20,
    fontWeight: '700',
    color: UI.text,
  },
  subtitle: {
    marginTop: 5,
    fontFamily: TYPE.sans,
    fontSize: 12,
    lineHeight: 17,
    color: UI.muted,
  },
  iconButton: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.055)',
    borderWidth: 1,
    borderColor: UI.border,
  },
  timer: {
    marginTop: 14,
    textAlign: 'center',
    fontFamily: TYPE.medium,
    fontSize: 24,
    fontWeight: '700',
    color: UI.text,
  },
  helper: {
    marginTop: 4,
    textAlign: 'center',
    fontFamily: TYPE.sans,
    fontSize: 11,
    color: UI.faint,
  },
  status: {
    marginTop: 12,
    textAlign: 'center',
    fontFamily: TYPE.sans,
    fontSize: 12,
    color: UI.muted,
  },
  transcriptBox: {
    minHeight: 76,
    marginTop: 16,
    padding: 12,
    borderRadius: 16,
    backgroundColor: 'rgba(255, 255, 255, 0.04)',
    borderWidth: 1,
    borderColor: UI.border,
  },
  transcriptLabel: {
    fontFamily: TYPE.medium,
    fontSize: 10,
    fontWeight: '700',
    color: UI.faint,
    marginBottom: 6,
    textTransform: 'uppercase',
  },
  transcriptText: {
    fontFamily: TYPE.sans,
    fontSize: 13,
    lineHeight: 18,
    color: UI.muted,
  },
  controls: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 16,
  },
  secondaryButton: {
    flex: 1,
    height: 46,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.04)',
    borderWidth: 1,
    borderColor: UI.border,
  },
  primaryButton: {
    flex: 1,
    height: 46,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: UI.cta,
  },
  secondaryText: {
    fontFamily: TYPE.medium,
    fontSize: 13,
    color: UI.text,
  },
  primaryText: {
    fontFamily: TYPE.medium,
    fontSize: 13,
    fontWeight: '700',
    color: '#08111F',
  },
  useButton: {
    height: 44,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 10,
    borderWidth: 1,
    borderColor: 'rgba(78, 139, 255, 0.28)',
    backgroundColor: 'rgba(78, 139, 255, 0.12)',
  },
  disabledButton: {
    opacity: 0.52,
  },
  useText: {
    fontFamily: TYPE.medium,
    fontSize: 13,
    color: UI.blue2,
  },
});
