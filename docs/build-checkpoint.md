# DROME Build Checkpoint

Last updated: May 28, 2026

## 1. Current Build Status

The current DROME build includes the following systems:

- Built: Onboarding
- Built: Auth/profile/DROME name confirmation
- Built: Manual task input
- Built: Brain Dump
- Built: Offline Brain Dump fallback
- Built: AI Brain Dump with rate limits
- Built: Task review/save
- Built: Non-actionable task filtering
- Built: Execution engine
- Built: Momentum
- Built: Re-entry/window mechanic
- Built: Rhythms
- Built: Due rhythms in execution
- Built: Flow State
- Built: Focus sounds
- Built: CIRCLE public/private rooms
- Built: CIRCLE receipts
- Built: Notifications foundation
- Built: Smart reminders foundation
- Built: Nearby reminders foundation
- Built: Foreground location permission
- Built: Behavioral events
- Built: Behavioral profile
- Built: Classification corrections
- Built: Model retraining pipeline foundation
- Built: Sentry/error handling
- Built: Offline sync status
- Built: Cache prewarming foundation
- Built: Premium/paywall

## 2. Partially Built / Needs Better UI

- First-use coach mark tours: baseline exists but needs proper premium UI.
- Smart reminders: foundation exists; deeper automation comes later.
- Nearby reminders: manual/foreground foundation exists; background/geofence support comes later.
- Behavioral profile: foundation exists; more personalized AI comes later.
- Cache prewarming: foundation exists; needs real production validation.

## 3. Intentionally Not Building Now

- Auto-archiving stale tasks: rejected. User should stay in control.
- Background location/geofencing: later.
- Calendar integration: later.
- Widget/quick capture: later.
- Voice Brain Dump: later due API/cost limits.
- Advanced shields: later.
- Full local TFLite classifier: later.
- Production coach marks: later with Claude Code/UI polish.

## 4. Current Product Philosophy

- DROME is an execution layer, not a task manager.
- DROME helps users start, continue, and restart.
- No guilt/shame/punishment framing.
- No automatic hiding/deleting/archiving user tasks.
- User-facing UI should avoid the word "session."
- Use Flow State, lock-in, work period, window, rhythm.

## 5. Immediate Next Best Steps

1. Full manual QA pass
2. Fix only bugs found during QA
3. UI polish pass with Claude Code
4. Proper coach-mark spotlight tours
5. Beta readiness pass
6. TestFlight/internal Android beta prep

## 6. Smoke Test Checklist

- Fresh install onboarding
- Existing user login
- Manual task input
- Brain Dump online/offline
- Non-actionable task clarification
- Home execution task selection
- Complete/skip task
- Momentum updates
- Re-entry screen
- Rhythm creation
- Due rhythm on Home
- Flow State start/end/sounds
- CIRCLE public room
- CIRCLE private room premium gate
- CIRCLE receipt/share
- Notifications test
- Nearby reminders toggle/test
- Paywall open/restore
- Offline banner/sync
- Error boundary does not break app

## 7. Known Risks

- First-use tour UI is not good enough.
- Some features are foundation-only.
- Edge Functions must be deployed after AI security changes.
- Supabase migrations must be applied manually.
- New native packages require new dev builds.
- Need QA on real Android/iPhone devices.
