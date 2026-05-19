# DROME Analytics Guide

DROME uses one PostHog setup in `components/providers/AppProviders.tsx`. Future screens should not create another provider or initialize PostHog directly. Use the helpers in `utils/analytics.js`.

## Import Helpers

```js
import {
  trackEvent,
  trackScreen,
  trackFeatureOpened,
  trackFeatureAction,
  trackFeatureCompleted,
  trackFeatureAbandoned,
  trackErrorSafe,
} from '@/utils/analytics';
```

Use `trackEvent` for specific product events. Use the feature helpers when adding a new screen or flow and you want consistent event names.

## Naming

Event names use `snake_case` and clear action names.

Good examples:
- `brain_dump_opened`
- `brain_dump_submitted`
- `notification_permission_requested`
- `onboarding_step_completed`
- `paywall_viewed`

Generic helper examples:

```js
trackFeatureOpened('brain_dump');
// brain_dump_opened

trackFeatureAction('brain_dump', 'task_removed', { task_count: 3 });
// brain_dump_task_removed

trackFeatureCompleted('onboarding', { step_count: 5 });
// onboarding_completed
```

## Privacy Rules

Never track:
- task titles
- rhythm titles
- brain dump text
- notes
- private user-written content
- message bodies
- raw sensitive information

Safe to track:
- category
- difficulty
- importance
- source
- frequency
- streak
- timing_state
- queue_count
- has_due_date
- has_due_time
- has_estimated_minutes
- used_ai
- used_voice
- plan
- country_code
- platform

The analytics helper also drops common private property keys like `title`, `text`, `body`, `message`, and `notes`, but callers should still avoid passing private content.

## Screen Tracking

For a screen view:

```js
trackScreen('paywall', { trigger_reason: 'smart_selection' });
// paywall_viewed
```

For simple open events:

```js
trackFeatureOpened('settings');
// settings_opened
```

## Future Event Recommendations

Brain Dump:
- `brain_dump_opened`
- `brain_dump_submitted`
- `brain_dump_tasks_generated`
- `brain_dump_task_accepted`
- `brain_dump_task_removed`

Notifications:
- `notification_permission_requested`
- `notification_permission_granted`
- `notification_permission_denied`
- `notification_preference_changed`
- `notification_tapped`

Paywall:
- `paywall_viewed`
- `paywall_cta_pressed`
- `paywall_closed`
- `restore_purchases_pressed`
- `subscription_started`

Onboarding:
- `onboarding_started`
- `onboarding_step_completed`
- `onboarding_completed`
- `onboarding_skipped`

Settings/Profile:
- `settings_opened`
- `setting_changed`
- `account_deleted_requested`
- `logout_pressed`

## Error Tracking

Use `trackErrorSafe` for metadata-only error tracking. Do not pass raw error messages from user content or API responses.

```js
trackErrorSafe('notification_permission_failed', {
  source: 'settings',
});
```

## Development Behavior

In development, analytics calls are logged to the console and still sent to PostHog so product events can be tested. In production, analytics sends silently and does not spam the console. Analytics failures must never block UI.
