export function getFriendlyErrorMessage(codeOrError, fallback = 'Something went wrong. Try again.') {
  const raw =
    typeof codeOrError === 'string'
      ? codeOrError
      : codeOrError?.code ?? codeOrError?.reason ?? codeOrError?.reasonType ?? codeOrError?.message;
  const normalized = String(raw ?? 'unknown').toLowerCase();

  if (normalized.includes('rate_limited') || normalized.includes('rate limited')) {
    return "You've reached today's AI limit.";
  }

  if (
    normalized.includes('missing_key') ||
    normalized.includes('missing_api_key') ||
    normalized.includes('setup_error') ||
    normalized.includes('usage_unavailable') ||
    normalized.includes('server_config') ||
    normalized.includes('missing_table')
  ) {
    return 'AI setup issue.';
  }

  if (normalized.includes('invalid_input') || normalized.includes('invalid input')) {
    return 'Try writing that as one clear action.';
  }

  if (
    normalized.includes('anthropic') ||
    normalized.includes('provider') ||
    normalized.includes('downstream') ||
    normalized.includes('ai_unavailable')
  ) {
    return 'AI is unavailable right now.';
  }

  if (normalized.includes('network') || normalized.includes('offline') || normalized.includes('internet')) {
    return "DROME can't connect right now. Try again in a moment.";
  }

  if (normalized.includes('timeout') || normalized.includes('api') || normalized.includes('edge')) {
    return "Something went wrong on our end. We've noted it.";
  }

  if (normalized.includes('sync')) {
    return "Your changes are safe and will sync when you're back online.";
  }

  if (normalized.includes('auth') || normalized.includes('token') || normalized.includes('expired')) {
    return 'Please sign in again to keep going.';
  }

  if (normalized.includes('payment') || normalized.includes('purchase') || normalized.includes('revenuecat')) {
    return 'There was an issue with your payment. Please check your details.';
  }

  if (normalized.includes('ai')) {
    return "AI features need a connection. Try again when you're back online.";
  }

  if (normalized.includes('location')) {
    return "Location access isn't available right now.";
  }

  if (normalized.includes('notification')) {
    return "Notifications aren't available right now.";
  }

  return fallback;
}
