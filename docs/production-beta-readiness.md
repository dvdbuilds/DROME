# DROME Production / Beta Readiness

Last updated: 2026-06-15

## Current Stable Checkpoints

Recent known-good checkpoints/tags:

- `task-review-visibility-v1-stable`
- `offline-sync-certification-support-v1`
- `full-system-qa-v1-reviewed`
- `offline-sync-qa-v1-stable`
- `notification-reminder-qa-v1-stable`
- `revenuecat-webhook-v1-stable`
- `external-capture-router-file-intake-v1-experimental`
- `external-capture-v1-stable`
- `android-widget-v5-final-stable`
- `android-widget-v5-silent-done-stable`
- `home-lock-in-v1-stable`
- `brain-dump-v1-stable`
- `task-lifecycle-v1-stable`
- `premium-gating-v1-stable`
- `circle-v1-stable`
- `flow-state-v1-stable`
- `nearby-reminders-v1-stable`
- `smart-reminders-v1-stable`
- `sync-reliability-v1-stable`
- `ai-rate-limits-v1-stable`

Use the newest stable tag before the failing area as the first rollback target.

## Production-Ready By Code Review

- Core Expo app config exists with stable identifiers:
  - iOS bundle id: `com.dvdbuilds.drome`
  - Android package: `com.dvdbuilds.drome`
  - Deep link scheme: `drome://`
- Home remains selective and execution-focused.
- All Tasks uses a review-specific loader, not the Home execution queue.
- Brain Dump has AI and local fallback paths.
- AI Edge Functions keep provider keys server-side.
- AI functions use internal auth validation and server-side entitlement/rate-limit checks.
- Offline/local-first task and rhythm behavior has been code-hardened.
- Notification permission is declared for Android 13+ with `android.permission.POST_NOTIFICATIONS`.
- Nearby/location permissions are opt-in and background location is disabled in app config.
- Calendar import is review-first and local-first.
- RevenueCat webhook code and entitlement migration exist.
- Android widget and external capture config plugins are explicit in `app.json`.

## Experimental / Not Yet Certified

- Android Share/File Intake is experimental due dev-build share testing issues.
- RevenueCat webhook premium sync is implemented and tagged, but still needs dashboard TEST and live sandbox validation.
- Offline/sync has code QA and a certification checklist, but still needs real-device airplane-mode certification.
- Android widget silent Done requires fresh native build testing on real devices.
- iOS build behavior is not certified yet.
- App store assets, screenshots, privacy labels, and review copy are later-stage work.

## Fresh Native Build Required

A fresh EAS/dev build is required after changes involving:

- Android widget config plugin: `./plugins/withAndroidQuickCaptureWidget`
- Android Share/File Intake config plugin: `./plugins/withAndroidShareCapture`
- Calendar permissions through `expo-calendar`
- Location permissions through `expo-location`
- Notification native permission/channel behavior through `expo-notifications`
- Audio/image picker permissions through `expo-audio` and `expo-image-picker`
- Sentry native integration through `@sentry/react-native/expo`

Expo Go is not enough for the Android widget, Android share target, background fetch, push notification behavior, or native permission changes.

## Supabase Deploy Required

Apply migrations before beta:

```sh
supabase db push
```

If applying manually, include the current migration set, especially:

- `supabase/migrations/004_revenuecat_entitlements.sql`
- AI usage/rate-limit tables if not already applied
- behavioral events/profile tables if not already applied
- task/rhythm/offline sync hardening SQL if not already applied

Deploy Edge Functions:

```sh
supabase functions deploy ai-brain-dump --no-verify-jwt
supabase functions deploy get-breakdown --no-verify-jwt
supabase functions deploy parse-rhythm --no-verify-jwt
supabase functions deploy analyze-attachment-dump
supabase functions deploy transcribe-voice-dump
supabase functions deploy revenuecat-webhook --no-verify-jwt
```

The AI functions and RevenueCat webhook still protect themselves internally. `--no-verify-jwt` is used where the function performs its own request validation.

## Environment Variables

Client-safe Expo variables go in `.env` and are bundled into the app because they start with `EXPO_PUBLIC_`:

- `EXPO_PUBLIC_SUPABASE_URL`
- `EXPO_PUBLIC_SUPABASE_ANON_KEY`
- `EXPO_PUBLIC_REVENUECAT_KEY`
- `EXPO_PUBLIC_SENTRY_DSN`
- `EXPO_PUBLIC_POSTHOG_API_KEY`
- `EXPO_PUBLIC_POSTHOG_HOST`
- `EXPO_PUBLIC_NOTIFICATION_PROJECT_ID` if used by notification tooling

Server-only Supabase secrets must never be put into Expo client code:

- `SUPABASE_SERVICE_ROLE_KEY`
- `REVENUECAT_WEBHOOK_SECRET`
- `REVENUECAT_PREMIUM_ENTITLEMENT_ID`
- `REVENUECAT_PREMIUM_PRODUCT_IDS`
- `ANTHROPIC_API_KEY`
- `ANTHROPIC_FAST_MODEL`
- `ANTHROPIC_SMART_MODEL`
- `OPENAI_API_KEY`
- `OPENAI_TRANSCRIBE_MODEL`

Set Supabase function secrets with:

```sh
supabase secrets set SUPABASE_SERVICE_ROLE_KEY=...
supabase secrets set REVENUECAT_WEBHOOK_SECRET=...
supabase secrets set REVENUECAT_PREMIUM_ENTITLEMENT_ID=premium
supabase secrets set REVENUECAT_PREMIUM_PRODUCT_IDS=drome_premium_monthly,drome_premium_yearly
supabase secrets set ANTHROPIC_API_KEY=...
supabase secrets set OPENAI_API_KEY=...
```

## RevenueCat Dashboard Gate

Before beta:

- Confirm RevenueCat app/platform products match store products.
- Confirm entitlement id matches `REVENUECAT_PREMIUM_ENTITLEMENT_ID`.
- Configure webhook URL:
  `https://<project-ref>.supabase.co/functions/v1/revenuecat-webhook`
- Configure webhook Authorization header:
  `Bearer <REVENUECAT_WEBHOOK_SECRET>`
- Send a RevenueCat TEST event.
- Confirm TEST event is stored for audit and does not grant premium.
- Run sandbox purchase, restore, cancellation, and expiration checks.

## Release Gate Checklist

### Local Checks

- [ ] `npm run typecheck`
- [ ] `npm run lint`
- [ ] `npx expo config --type introspect`
- [ ] `git diff --check`
- [ ] Confirm `.env` is not committed.
- [ ] Confirm no server secrets appear in client files.

### Supabase Migration Deploy

- [ ] Run `supabase db push` or manually apply migrations.
- [ ] Confirm `user_entitlements` exists.
- [ ] Confirm `webhook_events` exists.
- [ ] Confirm `ai_usage_events` exists.
- [ ] Confirm task/rhythm/behavioral/profile/cache tables exist as expected.
- [ ] Confirm RLS policies are active.

### Edge Function Deploy

- [ ] Deploy AI functions with `--no-verify-jwt`.
- [ ] Deploy `revenuecat-webhook` with `--no-verify-jwt`.
- [ ] Deploy attachment and voice functions.
- [ ] Confirm Edge Function logs do not print raw user text, task content, tokens, or API keys.

### Supabase Secrets

- [ ] `SUPABASE_SERVICE_ROLE_KEY`
- [ ] `REVENUECAT_WEBHOOK_SECRET`
- [ ] `REVENUECAT_PREMIUM_ENTITLEMENT_ID`
- [ ] `REVENUECAT_PREMIUM_PRODUCT_IDS`
- [ ] `ANTHROPIC_API_KEY`
- [ ] `OPENAI_API_KEY`
- [ ] Optional model override secrets

### Android Dev Build

- [ ] Build a fresh Android dev build after native plugin/config changes.
- [ ] Install on real Android device.
- [ ] Confirm notification permission prompt.
- [ ] Confirm Android widget appears as DROME Next Action.
- [ ] Confirm Android Share target appears if testing experimental intake.

### iOS Build Later

- [ ] Build fresh iOS dev/TestFlight build.
- [ ] Validate calendar/reminder permission strings.
- [ ] Validate notification permission flow.
- [ ] Validate RevenueCat purchase/restore.
- [ ] Validate Flow State audio behavior.

### Notifications

- [ ] Enable notifications.
- [ ] Send test notification.
- [ ] Tap notification and confirm DROME opens.
- [ ] Create due task and confirm reminder copy names the item.
- [ ] Complete task and confirm stale reminders do not persist.

### Offline Sync Airplane-Mode Certification

- [ ] Follow `docs/offline-sync-certification.md`.
- [ ] Create task offline.
- [ ] Edit twice offline.
- [ ] Complete offline.
- [ ] Delete/archive offline.
- [ ] Create/complete rhythm offline.
- [ ] Reopen offline.
- [ ] Reconnect.
- [ ] Confirm queue drains.
- [ ] Confirm no duplicate rows locally or in Supabase.

### Payment Restore / Premium Gating

- [ ] Free user sees paywall/gate for premium-only features.
- [ ] Premium/admin user can enter Flow State.
- [ ] Premium/admin user can host private CIRCLE if intended.
- [ ] Restore purchases works.
- [ ] Server-side AI entitlement ignores client-provided premium hints.

### Widget

- [ ] Widget shows same next action as Home after Home loads.
- [ ] Done completes through JS lifecycle.
- [ ] Lock In opens Flow State with task preselected.
- [ ] Missing task id does not complete/select random item.

### External Capture Experimental

- [ ] `drome://quick-capture` opens Quick Capture.
- [ ] Android Share text opens Quick Capture.
- [ ] Android Share text-like file routes through External Capture intake.
- [ ] Unsupported files show safe fallback and do not auto-save.
- [ ] Treat this area as experimental until real-device dev-client share reload behavior is certified.

### Privacy / Logging

- [ ] No task titles in analytics unless already part of local notification display.
- [ ] No Brain Dump text in analytics/Sentry.
- [ ] No calendar descriptions, attendees, emails, meeting links, or exact locations stored by import.
- [ ] No location coordinates logged for Nearby reminders.
- [ ] No tokens, service role keys, webhook secrets, Anthropic keys, or OpenAI keys logged.

### App Store Assets Later

- [ ] Production icon and adaptive icon final check.
- [ ] Splash final check.
- [ ] Store screenshots.
- [ ] Privacy nutrition labels.
- [ ] Support URL and privacy policy URL.
- [ ] App review notes for RevenueCat, notifications, calendar import, location, and AI.

## What Cannot Be Tested Today

- RevenueCat production webhook behavior without dashboard/sandbox event runs.
- Real store purchase/restore without store sandbox configuration.
- Real Android widget behavior without a fresh native build and device install.
- Android Share/File Intake reload behavior without real device/dev-client testing.
- iOS/TestFlight native permission and purchase behavior without an iOS build.
- Push delivery behavior without device token/project push configuration.

## Known Risks

- External Capture File Intake is useful but still experimental.
- RevenueCat webhook must be deployed and tested against the dashboard before beta.
- Edge Functions must be deployed after local changes; local code passing checks is not enough.
- Supabase migrations are not automatically applied by the app.
- Native plugin changes require fresh EAS/dev builds.
- Some app paths depend on real-device behavior that simulators do not fully cover.
- `.env.example` is a client env template only; server secrets live in Supabase secrets.

## Beta Go / No-Go

Go when:

- Local checks pass.
- Supabase migrations and functions are deployed.
- RevenueCat TEST and sandbox flows pass.
- Offline airplane-mode certification passes on at least one Android device.
- Notification and widget checks pass on a fresh Android build.
- No production logs expose private content or secrets.

No-go when:

- Sync can duplicate or lose tasks/rhythms.
- Premium entitlement cannot be verified server-side.
- AI functions require client secrets or unauthenticated access.
- Notification/widget actions complete the wrong item.
- Share/File Intake blocks normal app launch or Quick Capture.
