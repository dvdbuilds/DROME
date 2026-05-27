import { captureSafeException } from '@/services/monitoring/sentry';

export function withTimeout(promise, ms, reason = 'timeout') {
  let timeoutId;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error(reason)), ms);
  });

  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  });
}

function wait(delayMs) {
  return new Promise((resolve) => {
    setTimeout(resolve, delayMs);
  });
}

export async function withRetry(fn, attempts = 2, delayMs = 500) {
  let lastError = null;
  const safeAttempts = Math.max(1, Number(attempts) || 1);

  for (let attempt = 1; attempt <= safeAttempts; attempt += 1) {
    try {
      return await fn(attempt);
    } catch (error) {
      lastError = error;
      if (attempt < safeAttempts) {
        await wait(delayMs * attempt);
      }
    }
  }

  throw lastError;
}

export async function withFallback(primaryFn, fallbackFn) {
  try {
    return await primaryFn();
  } catch (error) {
    if (__DEV__) {
      console.warn('[api-wrapper] fallback used:', error?.message ?? error);
    }
    return fallbackFn(error);
  }
}

export async function safeAsync(fn, fallbackValue = null, label = 'async_operation') {
  try {
    return await fn();
  } catch (error) {
    if (__DEV__) {
      console.warn(`[safe-async] ${label} failed:`, error?.message ?? error);
    }
    captureSafeException(error, { label });
    return fallbackValue;
  }
}
