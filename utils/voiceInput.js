import { File } from 'expo-file-system';

import { supabase } from './supabase';

const MB = 1024 * 1024;
const MAX_AUDIO_BYTES = 10 * MB;
const MAX_DURATION_SECONDS = 120;
const SUPPORTED_AUDIO_TYPES = new Set([
  'audio/m4a',
  'audio/mp4',
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/webm',
  'audio/ogg',
]);

function audioTypeFromUri(uri) {
  const extension = String(uri ?? '').split('?')[0].split('.').pop()?.toLowerCase();
  switch (extension) {
    case 'm4a':
      return 'audio/m4a';
    case 'mp4':
      return 'audio/mp4';
    case 'mp3':
      return 'audio/mp3';
    case 'mpeg':
      return 'audio/mpeg';
    case 'wav':
      return 'audio/wav';
    case 'webm':
      return 'audio/webm';
    case 'ogg':
      return 'audio/ogg';
    default:
      return 'audio/m4a';
  }
}

function reasonMessage(reasonType) {
  switch (reasonType) {
    case 'audio_too_long':
      return 'Keep Voice Dumps under 2 minutes for now.';
    case 'audio_too_large':
      return 'That recording is too large. Try a shorter one.';
    case 'invalid_audio':
      return "I couldn't read this recording. Try recording again.";
    case 'empty_transcript':
      return "I couldn't hear anything clearly. Try recording again.";
    case 'openai_transient':
      return 'Voice transcription is busy right now. Try again in a moment.';
    default:
      return 'Voice transcription is busy right now. Try again in a moment.';
  }
}

export async function recordVoiceDump() {
  return { ok: false, reasonType: 'use_voice_sheet', message: 'Use VoiceInputSheet to record.' };
}

export async function stopVoiceDumpRecording() {
  return { ok: false, reasonType: 'use_voice_sheet', message: 'Use VoiceInputSheet to stop recording.' };
}

export async function prepareVoiceAudioForUpload(recordingUri) {
  if (!recordingUri) {
    return {
      ok: false,
      reasonType: 'invalid_audio',
      message: "I couldn't read this recording. Try recording again.",
    };
  }

  try {
    const file = new File(recordingUri);
    const size = Number(file.size ?? 0);
    if (size > MAX_AUDIO_BYTES) {
      return {
        ok: false,
        reasonType: 'audio_too_large',
        message: 'That recording is too large. Try a shorter one.',
      };
    }

    const fileType = file.type && SUPPORTED_AUDIO_TYPES.has(file.type)
      ? file.type
      : audioTypeFromUri(recordingUri);
    if (!SUPPORTED_AUDIO_TYPES.has(fileType)) {
      return {
        ok: false,
        reasonType: 'unsupported_file',
        message: 'That audio format is not supported yet.',
      };
    }

    const audioBase64 = await file.base64();
    if (!audioBase64) {
      return {
        ok: false,
        reasonType: 'invalid_audio',
        message: "I couldn't read this recording. Try recording again.",
      };
    }

    return {
      ok: true,
      payload: {
        audio_base64: audioBase64,
        file_type: fileType,
        file_name: file.name || `voice-dump.${fileType.split('/')[1] ?? 'm4a'}`,
      },
    };
  } catch (error) {
    if (__DEV__) {
      console.warn('[voice] audio read failed:', error?.message ?? error);
    }
    return {
      ok: false,
      reasonType: 'invalid_audio',
      message: "I couldn't read this recording. Try recording again.",
    };
  }
}

export async function transcribeVoiceDump(audioUri, metadata = {}) {
  const durationSeconds = Math.round(Number(metadata.durationSeconds ?? metadata.duration_seconds ?? 0));
  if (durationSeconds > MAX_DURATION_SECONDS) {
    return { ok: false, reasonType: 'audio_too_long', message: reasonMessage('audio_too_long') };
  }

  const prepared = await prepareVoiceAudioForUpload(audioUri);
  if (!prepared.ok) {
    return prepared;
  }

  try {
    const { data, error } = await supabase.functions.invoke('transcribe-voice-dump', {
      body: {
        ...prepared.payload,
        user_id: metadata.userId,
        is_premium: metadata.isPremium === true,
        duration_seconds: durationSeconds || undefined,
      },
    });

    if (__DEV__) {
      if (__DEV__) console.log('[voice] transcribe-voice-dump returned', {
        hasData: Boolean(data),
        hasError: Boolean(error),
        errorType: data?.error_type ?? data?.reason_type ?? null,
      });
    }

    if (error) {
      throw error;
    }

    if (!data?.success || !String(data?.transcript ?? '').trim()) {
      const reasonType = data?.error_type ?? data?.reason_type ?? 'openai_transient';
      return {
        ok: false,
        reasonType,
        message: data?.message ?? reasonMessage(reasonType),
      };
    }

    return {
      ok: true,
      transcript: mapTranscriptToBrainDumpInput(data.transcript),
      durationSeconds: data.duration_seconds ?? durationSeconds,
    };
  } catch (error) {
    if (__DEV__) {
      console.warn('[voice] transcription invoke failed:', error?.message ?? error);
    }
    return {
      ok: false,
      reasonType: 'openai_transient',
      message: reasonMessage('openai_transient'),
    };
  }
}

export function mapTranscriptToBrainDumpInput(transcript) {
  return String(transcript ?? '').replace(/\s+/g, ' ').trim();
}
