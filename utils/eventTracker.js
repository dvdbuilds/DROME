import {
  addToEventQueue,
  getEventQueue,
  syncEventQueue,
} from './sync';

export async function getLocalQueue() {
  return getEventQueue();
}

export { syncEventQueue };

export async function trackEvent(eventType, data = {}, userId) {
  if (!userId) {
    return { ok: false, message: 'Missing user id.' };
  }

  return addToEventQueue({
    ...data,
    user_id: userId,
    event_type: eventType,
  });
}
