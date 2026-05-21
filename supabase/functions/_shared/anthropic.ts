type AnthropicOptions = {
  model?: string;
  system?: string;
  prompt: string;
  max_tokens?: number;
  temperature?: number;
};

type AnthropicContentOptions = {
  model?: string;
  system?: string;
  content: unknown[];
  max_tokens?: number;
  temperature?: number;
};

const ANTHROPIC_MESSAGES_URL = 'https://api.anthropic.com/v1/messages';
const DEFAULT_FAST_MODEL = 'claude-haiku-4-5';
const DEFAULT_SMART_MODEL = 'claude-sonnet-4-5';

export function getAnthropicModel(kind: 'fast' | 'smart' = 'fast') {
  if (kind === 'smart') {
    return Deno.env.get('ANTHROPIC_SMART_MODEL') ?? DEFAULT_SMART_MODEL;
  }

  return Deno.env.get('ANTHROPIC_FAST_MODEL') ?? DEFAULT_FAST_MODEL;
}

export async function callAnthropicText(options: AnthropicOptions) {
  return callAnthropicContent({
    model: options.model,
    system: options.system,
    content: [
      {
        type: 'text',
        text: options.prompt,
      },
    ],
    max_tokens: options.max_tokens,
    temperature: options.temperature,
  });
}

export async function callAnthropicContent(options: AnthropicContentOptions) {
  const apiKey = Deno.env.get('ANTHROPIC_API_KEY');
  if (!apiKey) {
    console.error('[anthropic] missing ANTHROPIC_API_KEY');
    return { ok: false, text: null, reason: 'missing_api_key' };
  }

  const requestedModel = options.model ?? getAnthropicModel('fast');
  const requestBody = {
    model: requestedModel,
    max_tokens: options.max_tokens ?? 900,
    temperature: options.temperature ?? 0.2,
    system: options.system ?? '',
    messages: [
      {
        role: 'user',
        content: options.content,
      },
    ],
  };

  async function sendAnthropicRequest(model: string) {
    console.log('[anthropic] endpoint', ANTHROPIC_MESSAGES_URL);
    console.log('[anthropic] model', model);

    const response = await fetch(ANTHROPIC_MESSAGES_URL, {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        ...requestBody,
        model,
      }),
    });

    console.log('[anthropic] response status', response.status);
    console.log('[anthropic] response ok', response.ok);

    return response;
  }

  try {
    let response = await sendAnthropicRequest(requestedModel);

    if (response.status === 404 && requestedModel !== DEFAULT_FAST_MODEL) {
      console.error('[anthropic] model not found; retrying default fast model');
      response = await sendAnthropicRequest(DEFAULT_FAST_MODEL);
    }

    if (!response.ok) {
      let errorType = 'provider_error';
      try {
        const errorBody = await response.json();
        errorType = errorBody?.error?.type ?? errorBody?.type ?? errorType;
      } catch {
        errorType = response.status === 404 ? 'not_found' : errorType;
      }

      console.error('[anthropic] request failed', {
        status: response.status,
        statusText: response.statusText,
        errorType,
      });
      return {
        ok: false,
        text: null,
        reason: response.status === 404 ? 'model_or_endpoint_not_found' : errorType,
      };
    }

    const data = await response.json();
    const text =
      data?.content?.find((part: { type?: string; text?: string }) => part?.type === 'text')?.text
        ?.trim() ?? null;

    if (!text) {
      console.error('[anthropic] empty text response');
      return { ok: false, text: null, reason: 'empty_response' };
    }

    return { ok: true, text, reason: null };
  } catch (error) {
    console.error('[anthropic] request exception', error instanceof Error ? error.message : 'unknown');
    return { ok: false, text: null, reason: 'network_or_runtime_error' };
  }
}
