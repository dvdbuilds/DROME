import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

import { checkRateLimit } from '../_shared/rateLimit.ts';

const MAX_DURATION_SECONDS = 120;
const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
const REQUEST_TYPE = 'ai_voice_transcription';
const OPENAI_TRANSCRIPTION_URL = 'https://api.openai.com/v1/audio/transcriptions';
const AI_RATE_LIMITS = {
  free: 0,
  premium: 50,
} as const;
const SUPPORTED_AUDIO_TYPES = new Set([
  'audio/m4a',
  'audio/mp4',
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/webm',
  'audio/ogg',
]);
const EXTENSIONS: Record<string, string> = {
  'audio/m4a': 'm4a',
  'audio/mp4': 'mp4',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
};
const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, x-client-info, apikey, content-type',
  'access-control-allow-methods': 'POST, OPTIONS',
};

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'content-type': 'application/json' },
  });
}

function errorResponse(errorType: string, message: string, status = 400, extra: Record<string, unknown> = {}) {
  console.log('[transcribe-voice-dump] returning error', { error_type: errorType, status });
  return jsonResponse(
    {
      success: false,
      error_type: errorType,
      reason_type: errorType,
      message,
      ...extra,
    },
    status,
  );
}

function isFutureOrEmpty(timestamp: unknown) {
  if (!timestamp) return true;
  const expiresAt = new Date(String(timestamp)).getTime();
  return Number.isFinite(expiresAt) && expiresAt > Date.now();
}

async function verifyPremiumUser(userId: string, supabase: ReturnType<typeof createClient> | null) {
  if (!supabase) return false;

  const { data, error } = await supabase
    .from('users')
    .select('subscription, subscription_expires_at')
    .eq('id', userId)
    .maybeSingle();

  if (error) {
    console.error('[transcribe-voice-dump] premium check failed');
    return false;
  }

  return data?.subscription === 'premium' && isFutureOrEmpty(data?.subscription_expires_at);
}

function estimateBase64Bytes(base64: string) {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.floor((base64.length * 3) / 4) - padding;
}

function bytesFromBase64(base64: string) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function safeFileName(fileName: unknown, fileType: string) {
  const extension = EXTENSIONS[fileType] ?? 'm4a';
  const clean = String(fileName ?? '')
    .replace(/[^a-z0-9._-]/gi, '-')
    .slice(0, 80);
  return clean && clean.includes('.') ? clean : `voice-dump.${extension}`;
}

function safeOpenAiError(status: number) {
  if (status === 401 || status === 403) return 'openai_auth';
  if (status === 408 || status === 409 || status === 429 || status >= 500) return 'openai_transient';
  return 'openai_error';
}

async function callOpenAiTranscription({
  apiKey,
  audioBytes,
  fileType,
  fileName,
  model,
}: {
  apiKey: string;
  audioBytes: Uint8Array;
  fileType: string;
  fileName: string;
  model: string;
}) {
  const form = new FormData();
  form.append('model', model);
  form.append('response_format', 'json');
  form.append('file', new Blob([audioBytes], { type: fileType }), fileName);

  const response = await fetch(OPENAI_TRANSCRIPTION_URL, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${apiKey}`,
    },
    body: form,
  });

  console.log('[transcribe-voice-dump] OpenAI response', {
    status: response.status,
    ok: response.ok,
    model,
  });

  if (!response.ok) {
    return {
      ok: false,
      errorType: safeOpenAiError(response.status),
    };
  }

  const data = await response.json().catch(() => null);
  const transcript = String(data?.text ?? '').trim();
  return {
    ok: Boolean(transcript),
    transcript,
    errorType: transcript ? null : 'empty_transcript',
  };
}

Deno.serve(async (req) => {
  console.log('[transcribe-voice-dump] invoked');
  console.log('[transcribe-voice-dump] method', req.method);
  console.log('[transcribe-voice-dump] openai key exists', Boolean(Deno.env.get('OPENAI_API_KEY')));

  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS_HEADERS });
  }

  if (req.method !== 'POST') {
    return errorResponse('invalid_audio', 'Method not allowed.', 405);
  }

  try {
    const body = await req.json().catch(() => null);
    console.log('[transcribe-voice-dump] body parsed', Boolean(body));

    const apiKey = Deno.env.get('OPENAI_API_KEY');
    if (!apiKey) {
      return errorResponse('missing_openai_key', 'Voice transcription is not configured.', 500);
    }

    const userId = String(body?.user_id ?? '');
    const fileType = String(body?.file_type ?? '').toLowerCase();
    const durationSeconds = Number(body?.duration_seconds ?? 0);
    const audioBase64 = String(body?.audio_base64 ?? '');
    console.log('[transcribe-voice-dump] request shape', {
      user_id_exists: Boolean(userId),
      file_type: fileType || null,
      duration_seconds: Number.isFinite(durationSeconds) ? durationSeconds : null,
      has_audio: Boolean(audioBase64),
    });

    if (!userId) {
      return errorResponse('invalid_audio', 'Sign in again.', 401);
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    const supabase = supabaseUrl && serviceRoleKey ? createClient(supabaseUrl, serviceRoleKey) : null;
    const isPremium = await verifyPremiumUser(userId, supabase);
    console.log('[transcribe-voice-dump] verified is_premium', isPremium);
    if (!isPremium) {
      return errorResponse('not_premium', 'Voice Dump is a premium feature.', 200);
    }

    if (!audioBase64 || audioBase64.length < 64) {
      return errorResponse('invalid_audio', "I couldn't read this recording. Try recording again.");
    }

    if (!SUPPORTED_AUDIO_TYPES.has(fileType)) {
      return errorResponse('unsupported_file', 'That audio format is not supported yet.');
    }

    if (Number.isFinite(durationSeconds) && durationSeconds > MAX_DURATION_SECONDS) {
      return errorResponse('audio_too_long', 'Keep Voice Dumps under 2 minutes for now.');
    }

    if (Number.isFinite(durationSeconds) && durationSeconds > 0 && durationSeconds < 2) {
      return errorResponse('invalid_audio', 'That recording was too short.');
    }

    const estimatedBytes = estimateBase64Bytes(audioBase64);
    console.log('[transcribe-voice-dump] audio byte estimate', {
      estimated_bytes: estimatedBytes,
    });
    if (estimatedBytes > MAX_AUDIO_BYTES) {
      return errorResponse('audio_too_large', 'That recording is too large. Try a shorter one.');
    }

    if (supabase) {
      const rateLimit = await checkRateLimit(
        userId,
        REQUEST_TYPE,
        supabase,
        AI_RATE_LIMITS,
        'premium',
      );
      console.log('[transcribe-voice-dump] rate limit result', {
        user_id_exists: Boolean(userId),
        request_type: REQUEST_TYPE,
        is_premium: isPremium,
        selected_limit: rateLimit.selectedLimit,
        current_count_today: rateLimit.currentCountToday,
        remaining: rateLimit.remaining,
        allowed: rateLimit.allowed,
      });
      if (!rateLimit.allowed) {
        return errorResponse('rate_limited', 'Voice transcription limit reached for today.', 429, {
          remaining: 0,
          reset_at: rateLimit.resetAt,
        });
      }
    }

    let audioBytes: Uint8Array;
    try {
      audioBytes = bytesFromBase64(audioBase64);
    } catch {
      return errorResponse('invalid_audio', "I couldn't read this recording. Try recording again.");
    }

    const preferredModel = Deno.env.get('OPENAI_TRANSCRIBE_MODEL') ?? 'gpt-4o-mini-transcribe';
    const fileName = safeFileName(body?.file_name, fileType);
    let result = await callOpenAiTranscription({
      apiKey,
      audioBytes,
      fileType,
      fileName,
      model: preferredModel,
    });

    if (!result.ok && result.errorType === 'openai_error' && preferredModel !== 'whisper-1') {
      console.log('[transcribe-voice-dump] retrying fallback model');
      result = await callOpenAiTranscription({
        apiKey,
        audioBytes,
        fileType,
        fileName,
        model: 'whisper-1',
      });
    }

    if (!result.ok) {
      const errorType = result.errorType ?? 'openai_error';
      const message =
        errorType === 'empty_transcript'
          ? "I couldn't hear anything clearly. Try recording again."
          : errorType === 'openai_transient'
            ? 'Voice transcription is busy right now. Try again in a moment.'
            : 'Voice transcription is unavailable right now.';
      return errorResponse(errorType, message, errorType === 'empty_transcript' ? 200 : 502);
    }

    console.log('[transcribe-voice-dump] transcript ready', {
      transcript_length: result.transcript?.length ?? 0,
    });
    return jsonResponse({
      success: true,
      transcript: result.transcript,
      duration_seconds: Number.isFinite(durationSeconds) ? durationSeconds : undefined,
    });
  } catch (error) {
    console.error('[transcribe-voice-dump] safe failure', error instanceof Error ? error.message : 'unknown');
    return errorResponse('unknown', 'Voice transcription is unavailable right now.', 500);
  }
});
