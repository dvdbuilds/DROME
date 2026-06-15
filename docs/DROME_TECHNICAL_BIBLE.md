# DROME Founder/Developer Technical Bible

Last updated: June 15, 2026  
Checkpoint: `checkpoint-core-v2-stable`

This document is the working technical bible for DROME. It is written for David as founder/developer, for future Codex/Claude sessions, and for any human developer who needs to understand the product without accidentally turning it into a generic task manager.

It is intentionally documentation-only. If this file points out a bug, risk, or follow-up, the fix should happen in a separate scoped task.

---

## 0. How To Use This Bible

Read this document in three passes:

1. Product pass: read sections 1, 3, 24, 28, and 35. This explains what DROME is and what must not be broken.
2. Feature pass: read the feature section you are touching, then read its matching file cards in section 32.
3. QA pass: before shipping anything, run the relevant playbook in sections 26 and 27.

For future AI agents:

- Do not make product decisions by guessing. Check the Product Constitution first.
- Do not replace DROME's local-first execution model with a cloud-first task app.
- Do not expose "session" in user-facing copy. Internally, some old names may still exist.
- Do not hide, delete, archive, or punish stale tasks automatically.
- Do not send private task text, Brain Dump text, CIRCLE commitments, calendar details, locations, or invite codes to analytics or AI unless a future explicitly consented feature is designed for it.
- If you find a bug while doing documentation, document it under "Known Risks / Follow-Up Work." Do not fix it in the same pass unless the user explicitly asks.

Useful commands:

```bash
npm run typecheck
npm run lint
npx expo config --type introspect
git diff --check
```

Useful mental model:

```txt
Capture -> Review/Normalize -> Local save -> Sync later -> Home selects one next action
```

---

## 1. Product Constitution

DROME is an execution layer, not a task manager.

That means:

- DROME helps the user start, continue, and restart.
- DROME should calmly choose one useful next action.
- DROME should not create a stressful backlog feeling on Home.
- DROME should preserve all user-created work somewhere trustworthy, especially in All Tasks.
- DROME should never use guilt, shame, punishment, streak pressure, or "you failed" framing.

Core language:

- Use: action, next action, rhythm, work period, window, lock-in, Flow State, reminder, useful moment.
- Avoid user-facing: session, failed, missed, behind, streak broken, task dump, backlog.

Product non-negotiables:

- Home is selective. All Tasks is comprehensive.
- User data is local-first.
- Network failures must not block core user action.
- AI is an enhancement, not a dependency.
- Calendar import is review-first.
- Nearby reminders are opt-in and privacy-conscious.
- Flow State is deliberate lock-in, not a punishment box.
- CIRCLE is quiet accountability, not social pressure.
- Premium gating can guide UX, but server-side features must enforce entitlements server-side.

Future contributors should ask:

```txt
Does this help the user return to motion?
Does this preserve user trust?
Does this avoid turning DROME into a generic task manager?
```

---

## 2. Beginner Programming Primer

This section explains the programming ideas used in DROME.

### React Native and Expo

DROME is a React Native app built with Expo. React Native lets JavaScript render native mobile screens. Expo adds tools for routing, builds, permissions, notifications, calendar access, location, and native configuration plugins.

Simple screen idea:

```jsx
export default function ExampleScreen() {
  const [title, setTitle] = useState('');

  return (
    <View>
      <Text>{title}</Text>
      <Button title="Change" onPress={() => setTitle('New title')} />
    </View>
  );
}
```

Beginner translation:

- `useState` stores changing screen data.
- `onPress` runs when the user taps.
- Re-rendering means React redraws the UI from the latest state.

### Expo Router

DROME uses file-based routing. A file in `app/` becomes a route.

Examples:

- `app/(app)/index.jsx` -> main Home screen.
- `app/tasks.jsx` -> All Tasks / Task Manager.
- `app/brain-dump.jsx` -> Brain Dump.
- `app/quick-capture.jsx` -> external capture route.
- `app/flow-state.jsx` -> Flow State.

Route groups like `(app)` organize files without always becoming visible URL segments.

### Async/Await

Most storage, sync, and network work is asynchronous.

```js
async function saveSomething() {
  const result = await createTask(draft, userId);
  return result;
}
```

Beginner translation:

- `async` means this function may wait for work.
- `await` pauses this function until the promise finishes.
- Always handle failures because storage/network can fail.

### Local-First

DROME writes user actions locally first. The cloud catches up later.

Pseudocode:

```txt
user taps save
  -> write task to local storage
  -> enqueue sync operation
  -> try sync if online
  -> UI continues either way
```

This is why offline creation should feel normal.

### Source of Truth

Different screens have different sources of truth.

- Home: current action selected by execution logic.
- All Tasks: saved remaining normal tasks from review loader.
- Widget: should mirror Home's current action snapshot.
- Supabase: remote backup/sync state, not the only runtime truth.

### Ids

DROME commonly deals with:

- `id`: the main item id used by much of the app.
- `local_id`: local storage id.
- `remote_id`: Supabase row id.
- virtual ids like `rhythm:<id>:<dueKey>` for due rhythm execution items.

Common mistake:

```txt
Only checking item.id may fail if the item arrived as local_id or remote_id.
```

Use identity helpers where available.

### Effects and Race Conditions

React effects can run more than once. Async work can return out of order.

The All Tasks flicker bug was a classic pattern:

```txt
load A starts
load B starts
load B finishes with tasks
load A finishes later with empty result
screen becomes empty
```

Fix pattern:

```txt
requestId += 1
localRequestId = requestId
fetch data
if localRequestId is still latest:
  update state
```

### Native Plugins

DROME has Android native behavior generated by Expo config plugins:

- Android widget.
- Android share capture.

These are not normal JavaScript-only features. Native changes require a fresh dev build or production build.

---

## 3. System Architecture Overview

High-level architecture:

```mermaid
flowchart TD
  User["User"] --> Capture["Input Surfaces"]
  Capture --> Manual["Manual Input"]
  Capture --> BrainDump["Brain Dump"]
  Capture --> QuickCapture["Quick Capture / Deep Link"]
  Capture --> Share["Android Share Intake"]
  Capture --> Calendar["Calendar Import Review"]

  Manual --> TaskManager["Task Manager"]
  BrainDump --> Review["Draft Review"]
  QuickCapture --> TaskManager
  Share --> IntakeRouter["External Capture Router"]
  Calendar --> CalendarRules["Rule-Based Suggestions"]

  Review --> TaskManager
  Review --> RhythmManager["Rhythm Manager"]
  CalendarRules --> TaskManager
  CalendarRules --> RhythmManager

  TaskManager --> LocalStore["Local Store"]
  RhythmManager --> LocalStore
  LocalStore --> SyncQueue["Sync Queue"]
  SyncQueue --> Supabase["Supabase"]

  LocalStore --> Execution["Execution Engine"]
  RhythmManager --> RhythmDue["Due Rhythm Utility"]
  RhythmDue --> Execution
  Execution --> Home["Home: One Next Action"]

  Home --> WidgetSnapshot["Android Widget Snapshot"]
  WidgetSnapshot --> AndroidWidget["Android Widget"]

  Home --> Flow["Flow State"]
  Home --> CompleteSkip["Complete / Later"]
  CompleteSkip --> TaskManager
  CompleteSkip --> RhythmManager

  Notifications["Notifications / Smart Reminders"] --> Home
  Nearby["Nearby / Location Context"] --> Notifications
  Behavioral["Behavioral Events / Profile"] --> Execution
  Behavioral --> Notifications
```

Server-side architecture:

```mermaid
flowchart LR
  App["Expo App"] -->|User JWT + anon key| Edge["Supabase Edge Functions"]
  Edge --> Auth["Internal Auth Validation"]
  Auth --> Entitlements["user_entitlements / users fallback"]
  Entitlements --> RateLimits["ai_usage_events"]
  RateLimits --> Anthropic["Anthropic Claude"]
  Edge --> AppFallback["Structured Error -> Local Fallback"]

  RevenueCat["RevenueCat Webhook"] --> Webhook["revenuecat-webhook Edge Function"]
  Webhook --> EntitlementsTable["user_entitlements"]
  Webhook --> LegacySnapshot["users.subscription snapshot"]
```

Core rule:

```txt
Client hints are never final security decisions.
Server validates user identity and entitlement again.
```

---

## 4. Route Map

### Root and Auth

`app/_layout.tsx`

- Root app shell.
- Initializes auth-dependent behavior, sync restore, notifications, deep links, share intake, widget actions, RevenueCat, and error handling.
- Handles external links such as:
  - `drome://quick-capture`
  - `drome://quick-capture?text=...`
  - `drome://widget-action?action=complete&taskId=...`
  - Android share payloads.

`app/index.tsx`

- Entry route.
- Usually redirects into onboarding/authenticated app based on auth/profile state.

`app/(onboarding)/index.tsx`

- Onboarding start.

`app/profile-setup.jsx`

- User profile/DROME name confirmation flow.

### Main App

`app/(app)/_layout.jsx`

- Layout for authenticated app group.

`app/(app)/index.jsx`

- Home / current action.
- The main execution screen.
- Shows one selected action, momentum/window state, and actions like complete, later, breakdown, lock-in.

`app/tasks.jsx`

- All Tasks / Task Manager.
- Trustworthy review of saved remaining normal tasks.
- Uses review-specific loader, not Home execution queue.

`app/input.jsx`

- Manual task input route.

`app/brain-dump.jsx`

- Messy natural input route.
- AI and local fallback extraction.
- Draft review/save.

`app/quick-capture.jsx`

- Minimal capture route for deep links, shortcuts, Android share routing, and future widgets/share sheet.

`app/flow-state.jsx`

- Premium deliberate lock-in mode.
- Can receive `taskId` route param.

`app/rhythms.jsx` and `app/(app)/rhythms.jsx`

- Rhythm creation/progress screens.

`app/calendar-import.jsx`

- Device calendar import review.
- Stages calendar items locally and suggests DROME item types.
- Review-first, no automatic conversion.

`app/circle.jsx`

- CIRCLE lobby/list/create/join.

`app/circle-room.jsx`

- CIRCLE room details and receipts.

`app/paywall.jsx`

- Paywall / premium gate route.

`app/reentry.jsx`

- Re-entry/window mechanic.

`app/(app)/breakdown.jsx`

- Breakdown route.

`app/(app)/insights.jsx`

- Lightweight behavioral insights.

`app/(app)/profile.jsx`

- Profile/settings/dev tools.

`app/widget-action.jsx`

- Safety route for widget action fallback.

---

## 5. Data Model Map

This is a practical model map, not a complete database reference.

### Local Store Records

Local records usually look like:

```txt
{
  local_id,
  remote_id,
  user_id,
  data,
  sync_status,
  created_at,
  updated_at,
  deleted_at
}
```

The UI usually sees a materialized item:

```txt
{
  ...data,
  id,
  local_id,
  remote_id,
  sync_status
}
```

### Tasks

Important fields:

- `id`
- `local_id`
- `remote_id`
- `user_id`
- `title`
- `category`
- `importance`
- `difficulty`
- `estimated_minutes`
- `due_date`
- `due_time`
- `preferred_time`
- `status`
- `skip_count`
- `source`
- `is_actionable`
- `created_at`
- `updated_at`
- `completed_at`
- `deleted_at`

Task statuses are used to decide if an item is active, completed, deleted, or deferred.

### Rhythms

Important fields:

- `id`
- `local_id`
- `remote_id`
- `title`
- `category`
- `difficulty`
- `estimated_minutes`
- `scheduled_time`
- `preferred_time`
- `next_due_at`
- `last_completed_at`
- `last_completed_due_key`
- `status`
- `source`

Due rhythms are not duplicated into real tasks. They are usually virtual execution items.

Virtual rhythm item example:

```txt
{
  id: "rhythm:<rhythmId>:<dueKey>",
  type: "rhythm",
  source: "rhythm",
  rhythm_id,
  title,
  rhythm_urgency,
  is_actionable: true
}
```

### Sync Queue

Sync operations are queued locally so the app can keep working offline.

Common operation types:

- `create_task`
- `update_task`
- `delete_task`
- `create_rhythm`
- `update_rhythm`
- `delete_rhythm`
- behavioral/profile/cache operations where supported.

### Supabase Tables

Important tables/migrations in this repo include:

- `tasks`
- `rhythms`
- `rhythm_progress`
- `flow_states`
- `work_periods`
- legacy/internal `sessions`
- `behavioral_events`
- `behavioral_profiles`
- `classification_corrections`
- `breakdown_cache`
- `ai_usage_events`
- `circle_rooms`
- `circle_members`
- `circle_receipts`
- `user_entitlements`
- `webhook_events`

### Entitlements

Premium is read from:

1. `user_entitlements` first, for RevenueCat-managed production state.
2. Legacy `users.subscription` fallback for admin/manual grants.

AI Edge Functions must derive premium/free server-side.

---

## 6. Source Preservation

The `source` field matters because DROME learns where an item came from.

Common sources:

- `manual_input`
- `brain_dump`
- `ai_brain_dump`
- `local_brain_dump`
- `quick_capture`
- `deep_link`
- `android_share`
- `ios_shortcut`
- `share`
- `calendar_import`
- `rhythm`

Why this matters:

- Calendar-created tasks should keep `source: calendar_import`.
- Quick Capture tasks should keep `source: quick_capture` or the normalized external source.
- Brain Dump tasks should keep Brain Dump source.
- Sync merge must not overwrite a meaningful source with a generic source.

Common mistake:

```txt
Creating a task with only { title } and forgetting source/category/actionability fields.
```

Safe pattern:

```txt
Build draft -> normalize fields -> createTaskFromDraft/createTask -> local-first save
```

Manual tests:

- Create manual task and verify source.
- Save Brain Dump task and verify source.
- Save Quick Capture task and verify source.
- Save Calendar task/prep task and verify source.
- Reopen app and confirm source did not change.

---

## 7. Home / Current Action

Home is DROME's execution surface. It should feel like DROME calmly found one useful thing to start.

Main files:

- `app/(app)/index.jsx`
- `utils/currentActionSelector.js`
- `utils/executionEngine.js`
- `utils/rhythmDue.js`
- `utils/widgetSnapshot.js`

Home does not show the whole backlog. It selects a current action from tasks, due rhythms, momentum, timing, and profile context.

Flow:

```txt
load tasks/rhythms/profile/momentum
  -> build execution candidates
  -> select current action
  -> render one selected action
  -> user completes, defers, breaks down, or locks in
```

Important behavior:

- Home may skip vague/non-actionable tasks.
- Home may surface due rhythms.
- Home should not show completed/deleted tasks.
- Home current action is the source of truth for Android widget display.
- Home should not become All Tasks.

Common mistakes:

- Using All Tasks review loader as Home selector.
- Using Home execution queue as All Tasks source of truth.
- Letting widget refresh choose `queue[0]` instead of Home current action.
- Adding guilt copy for skipped/deferred work.

Manual tests:

- Create several tasks. Home shows one action, not a list.
- Complete current task. Home moves to a sensible next action.
- Defer current task. Home does not punish the user.
- Add due rhythm. Home can surface it.
- Open All Tasks. Saved tasks still exist there even if Home is selective.

---

## 8. All Tasks / Task Review

All Tasks is the trust surface. If the user saved something, they must be able to find it here unless it is completed/deleted/archived.

Main file:

- `app/tasks.jsx`

Main loader:

- `getTaskReviewItems()` from `utils/taskManager.js`

Important rule:

```txt
All Tasks must not use getActiveQueue as its source of truth.
```

Why:

- `getActiveQueue` is execution-focused.
- It may exclude vague, future, or not-currently-useful tasks.
- All Tasks is review-focused.

Current pattern:

```txt
normalTasks state
dueRhythms state
isLoading state
hasLoaded state
requestId guard
```

The screen should not set tasks to `[]` at refresh start. It should keep existing visible tasks until the latest request finishes.

Grouping:

- Ready/current tasks.
- Upcoming/scheduled tasks.
- Due rhythms separately.

Common mistakes:

- Showing empty state before first load completes.
- Letting an older async response overwrite newer task data.
- Grouping future/morning tasks into hidden instead of Upcoming.
- Letting rhythm loader overwrite normal task list.

Manual tests:

- Open All Tasks with saved tasks. No flash to empty.
- Navigate away/back repeatedly. Tasks remain visible.
- Brain Dump: "Buy rice / Call John / Submit assignment / Pick Eliza from school tomorrow morning." All appear; future item goes Upcoming.
- Complete a rhythm. Completed rhythm does not show as due.
- With zero tasks, empty state appears only after load completes.

---

## 9. Task Lifecycle

Main files:

- `utils/taskManager.js`
- `utils/taskStore.js`
- `utils/localStore.js`
- `utils/sync.js`

Core lifecycle:

```txt
create -> active -> update/skip/defer -> complete/delete -> sync later
```

Create:

```txt
createTask(draft, userId)
  -> assign ids
  -> save local pending record
  -> enqueue create_task
  -> try processSyncQueue
  -> return local materialized item
```

Complete:

```txt
completeTask(taskId, userId)
  -> resolve task identity
  -> guard if already completed
  -> update local status completed
  -> enqueue sync update
  -> cancel stale reminders
  -> update momentum/events
```

Skip/defer:

```txt
skipTask(taskId, userId)
  -> increment/preserve skip_count
  -> set deferred/skip state as supported
  -> no punishment copy
```

Delete/remove:

```txt
deleteTask(taskId, userId)
  -> soft-delete locally
  -> enqueue delete
  -> cancel reminders
```

Important reliability rules:

- Completion should be idempotent.
- Repeated taps should not duplicate completion.
- Completed/deleted tasks should not reappear after sync.
- Local pending changes should not be overwritten by stale cloud rows.
- Source must be preserved.

Manual tests:

- Create manual task online/offline.
- Edit title/category/difficulty/due time.
- Complete offline, reopen offline, reconnect.
- Delete offline, reconnect, confirm no reappearance.
- Confirm Home no longer shows completed/deleted item.

---

## 10. Brain Dump

Main files:

- `app/brain-dump.jsx`
- `utils/aiClient.js`
- task/rhythm draft helpers in stores/managers.

Product intent:

Brain Dump lets the user write messy thoughts and get draft DROME items without losing intent.

Paths:

```txt
User text
  -> AI Brain Dump if available/allowed
  -> local fallback if AI unavailable/offline/rate-limited
  -> review drafts
  -> save selected tasks/rhythms
```

AI path:

- Calls Supabase Edge Function through `utils/aiClient.js`.
- Uses authenticated user token.
- Server validates auth and entitlement.
- Fallback remains available.

Fallback path:

- Extracts simple actions.
- Avoids creating junk from vague emotional text where possible.
- Can recognize some recurring/rhythm language.

Save path:

- Task drafts go through existing task creation path.
- Rhythm drafts go through existing rhythm creation path.
- Failed saves should not be marked saved.
- Repeated taps should not duplicate saved items.

Common mistakes:

- Making Brain Dump AI-only.
- Logging raw Brain Dump text.
- Saving vague emotional text as a fake task.
- Marking a draft saved before `createTaskFromDraft`/`createRhythmFromDraft` returns a valid entity id.
- Losing mixed task/rhythm drafts during review.

Manual tests:

- "study thermo tomorrow, buy detergent, call dad" -> 3 task drafts.
- "go to the gym every Monday morning" -> rhythm draft.
- "I feel overwhelmed and I don't know where to start" -> no junk task; calm fallback/clarify.
- "every Friday clean my room and submit assignment tomorrow" -> rhythm + task if supported.
- Turn off network. Local fallback still creates reasonable drafts.

---

## 11. Quick Capture

Main files:

- `app/quick-capture.jsx`
- `utils/quickCapture.js`

Deep links:

- `drome://quick-capture`
- `drome://quick-capture?text=prepare%20dinner`
- `drome:///quick-capture?text=prepare%20dinner`

Product intent:

Quick Capture is not another in-app task manager button. It is the foundation for outside-app capture: shortcuts, widgets, notification actions, and future share sheet.

Flow:

```txt
external link/source
  -> normalize payload
  -> route Quick Capture
  -> user edits
  -> save one clear action
  -> create task with source
  -> return Home
```

Important helpers:

- `normalizeDraftText`
- `normalizeQuickCapturePayload`
- `parseQuickCaptureDeepLink`
- pending capture storage for auth/onboarding handoff.

Source handling:

Valid sources:

- `quick_capture`
- `deep_link`
- `android_share`
- `ios_shortcut`
- `share`

`shortcut` is normalized to `ios_shortcut`.

Common mistakes:

- Auto-saving without user review.
- Losing text if auth/onboarding redirects.
- Saving empty/whitespace input.
- Duplicating the same capture on repeated deep link.
- Treating Quick Capture as Brain Dump.

Manual tests:

- Open `drome://quick-capture?text=prepare%20dinner`.
- Open `drome://quick-capture?text=buy%20detergent%20%26%20rice`.
- Open with no text.
- Share the same deep link twice quickly.
- Save and verify source is `quick_capture` or normalized source.

---

## 12. External Capture

Main files:

- `utils/intakeRouter.js`
- `utils/quickCapture.js`
- `app/_layout.tsx`
- `plugins/withAndroidShareCapture.js`

External capture covers:

- Android Share Sheet text/link.
- Android Share Sheet safe text-like files.
- Future iOS Shortcut.
- Future Share Sheet.

Router model:

```txt
external payload
  -> normalize source/text/file metadata
  -> classify:
       one clear action -> Quick Capture
       multi-item/messy/list/file text -> Brain Dump
       unsupported file -> Brain Dump unsupported-file path
  -> store pending intake
  -> route after auth/navigation ready
```

Important behavior:

- Android share cold start waits until auth/navigation is ready.
- Native Android module caches pending share payload in SharedPreferences to survive dev-client reload.
- Payload is cleared only after JS consumes it.
- No auto-save.
- No raw shared content in logs.

Current status:

- External Capture Router/File Intake is experimental in production readiness docs because dev-build share behavior requires real-device testing.
- The Android native plugin is Android-scoped.

Common mistakes:

- Consuming Android share intent too early during initial URL flow.
- Treating the native payload as consumed before JS receives it.
- Logging raw shared text/URLs/file contents.
- Adding ACTION_SEND_MULTIPLE before v1 is stable.

Manual tests:

- Share Chrome article to DROME -> Quick Capture.
- Share simple `.txt`: "Call mum tomorrow" -> Quick Capture.
- Share multi-line `.txt`:
  - "Buy rice"
  - "Call John"
  - "Submit assignment"
  -> Brain Dump.
- Share unsupported PDF/image -> calm unsupported-file path, no crash.
- Share same content twice -> no infinite repeated routing loop.

---

## 13. Flow State

Main files:

- `app/flow-state.jsx`
- `utils/flowState.js`
- `utils/subscription.js`
- `app/(app)/index.jsx` for Home Lock In route.

Product intent:

Flow State is premium deliberate lock-in mode. It helps the user focus on one selected task without punishment.

Entry points:

- Home `Lock In` button.
- Widget `Lock In` button.
- Direct route `/flow-state?taskId=<taskId>`.

Important behavior:

- Premium gate must happen inside Flow State, not only in Home UI.
- `taskId` can match `id`, `local_id`, `remote_id`, or related task id fields.
- If task is missing/completed/deleted, fail safely.
- Exiting Flow State should not complete task.
- Completing from Flow State should complete once through task lifecycle.
- Focus sounds must stop on exit.

Pseudocode:

```txt
read route taskId
check premium/admin entitlement
load active tasks
match task by id/local_id/remote_id
if match:
  select task
else:
  calm fallback
```

Common mistakes:

- Letting route access bypass premium gate.
- Auto-completing task on exit.
- Creating duplicate work-period/activity records.
- Leaving focus sound playing after exit/background.
- Using "session" in copy.

Manual tests:

- Start Flow State from Home.
- Exit without completing. Task remains active.
- Complete from Flow State. Task is completed once.
- Open invalid `taskId`. No crash/no random task.
- Free user sees gate; premium/admin enters.
- Start sound, exit, confirm sound stops.

---

## 14. Rhythms

Main files:

- `app/rhythms.jsx`
- `app/(app)/rhythms.jsx`
- `utils/rhythmManager.js`
- `utils/rhythmStore.js`
- `utils/rhythmDue.js`
- `utils/executionEngine.js`

Product intent:

Rhythms are recurring actions/routines. They live in their own section, but due rhythms can feed the main execution loop.

Due logic:

- Archived/paused rhythms are not due.
- `next_due_at` due when now is after it.
- Scheduled time due around/after scheduled time.
- Untimed due-today rhythms escalate through the day:
  - before noon: low
  - 12pm-5pm: medium
  - 5pm-9pm: high
  - after 9pm: critical

Virtual execution item:

```txt
rhythmToExecutionItem(rhythm)
  -> task-like item
  -> type: rhythm
  -> source: rhythm
  -> rhythm_id
  -> rhythm_urgency
```

Completion:

```txt
markRhythmCompletedFromExecution(rhythmId)
  -> resolve rhythm
  -> check due key
  -> guard duplicate completion
  -> update rhythm progress/next due
  -> track event/momentum
```

Important behavior:

- Do not duplicate due rhythm as a real task.
- Completing due rhythm should update progress once.
- Deferring rhythm should not mark it missed.
- All Tasks can show due rhythms separately, never completed rhythms.

Common mistakes:

- Generating a new task every time a rhythm is due.
- Showing archived/paused rhythms.
- Recreating completed due rhythm after reopen.
- Using guilt copy like "missed."

Manual tests:

- Create scheduled rhythm; it appears due after time.
- Create untimed rhythm; urgency increases through day.
- Complete due rhythm from Home; progress updates once.
- Reopen app; no duplicate rhythm instance.
- Defer rhythm; no punishment copy.

---

## 15. Notifications / Smart Reminders

Main files:

- `utils/notifications.js`
- `utils/smartReminders.js`
- `app/_layout.tsx`
- `app/(app)/profile.jsx` for test/dev entry points where present.

Product intent:

Notifications should help the user act at useful moments. They should be specific, calm, and task-bound.

Notification principles:

- Include the actual task/rhythm title when notifying about a task/rhythm.
- Include useful timing/context.
- Avoid vague "time to do this task" copy.
- Avoid guilt/shame/streak pressure.
- Use stable identifiers to prevent duplicates.
- Completing/deleting/editing should cancel or reschedule stale reminders.

Smart reminder selection:

- Prefer actionable tasks.
- Prefer due rhythms when relevant.
- Prefer clear next actions.
- Use behavioral profile windows if available.
- Fall back gracefully if profile missing.
- Apply cooldown/duplicate protection.

Payload should include:

- `taskId` or `itemId`
- `itemType`
- `source`
- title snapshot for display
- deep link target where supported

Notification actions:

- Start/Open should open DROME safely.
- Later should not punish the user.
- Done-like completion must go through JS/task lifecycle, not native mutation.

Common mistakes:

- Scheduling duplicate reminders on every app open.
- Leaving reminders active after task completion.
- Showing location/generic reminders without task title.
- Logging private task arrays.

Manual tests:

- Enable notifications.
- Send test notification.
- Create due-time task; verify title and time context.
- Edit due time; old notification should not duplicate.
- Complete task; stale reminder should not fire.
- Tap notification; app opens safely.

---

## 16. Nearby / Location Context

Main files:

- `utils/locationContext.js`
- `utils/notifications.js`
- `utils/smartReminders.js`
- Profile/settings toggle where present.

Product intent:

Nearby reminders should notify when action becomes possible, not because DROME is tracking the user creepily.

Examples:

- "Buy detergent" near grocery store.
- "Pick up medicine" near pharmacy.
- "Withdraw cash" near ATM/bank.
- "Print assignment" near campus/library/printing shop.

Current model:

- Opt-in only.
- Foreground/location context foundation.
- Category/context matching, not full geofencing.
- No background geofence system in current stable foundation.

Privacy rules:

- Do not silently collect location.
- Do not store precise calendar event locations by default.
- Do not send coordinates to AI.
- Do not log exact coordinates.
- Nearby remains separate from Calendar Import.

Notification copy:

Good:

```txt
Title: Buy detergent
Body: You're near a grocery store. This is possible now.
```

Bad:

```txt
You forgot something.
You missed this.
Time to do this task?
```

Common mistakes:

- Triggering nearby reminders when toggle is off.
- Reminding completed/deleted tasks.
- Spamming while user stays near same place.
- Storing exact places automatically.

Manual tests:

- Enable Nearby.
- Deny permission; no crash.
- Allow permission; opt-in state persists.
- Create grocery-like task; run nearby check.
- Notification includes task title and calm why-now copy.
- Complete task; it no longer triggers.

---

## 17. Calendar Import

Main files:

- `app/calendar-import.jsx`
- `utils/calendarImport.js`
- `utils/calendarConversionRules.js`

Product intent:

Calendar Import converts calendar items into execution support after user review. DROME is not a calendar app.

Core rules:

- Device calendar import only in v1.
- No Google Calendar API yet.
- No Google Tasks API yet.
- No two-way sync.
- No calendar month/week/day views.
- No AI in v1 import dependency.
- No automatic DROME item creation without review.

Import fields:

Read/store:

- event/reminder id where available
- calendar/source id
- title
- start/end time
- all-day flag
- recurrence summary if available
- timezone if available
- last modified timestamp if available
- item type (`event`, `reminder`, `birthday`, `unknown`, future `task_later`)

Avoid reading/storing:

- descriptions/notes
- attendees/emails
- meeting links
- exact locations
- organizer info
- full history

Import window:

- 14 days
- 30 days
- 60 days
- 90 days

Suggestion model:

- `task`
- `rhythm`
- `reminder`
- `execution_window`
- `social_reminder`
- `ignore` / low-priority/no-action suggestion

Anchor/support model:

```txt
Calendar item: First Exam
  -> anchor commitment
  -> if no support exists: suggest Study for First Exam

Calendar items: Study for First Exam + First Exam
  -> Study item addable
  -> Exam appears as covered anchor
  -> no duplicate prep
```

Covered anchors:

- Still visible in review.
- Do not create duplicate prep.
- Can be kept on calendar/reviewed without pretending a DROME task was created.

Common mistakes:

- Letting AI failure make import count zero.
- Hiding anchor events just because support was found.
- Treating birthdays as productivity deadlines.
- Re-adding "Ignore" as a primary destructive-looking action.
- Marking converted before a valid created entity id exists.

Manual tests:

- Calendar has only "First Exam" -> suggests study/prep.
- Calendar has "Study for First Exam" + "First Exam" -> both visible, no duplicate prep.
- Calendar has "Prep for work" + "Work" -> both visible, no duplicate prep.
- Add one item; it disappears from active review and appears in DROME.
- Select all; only addable items save.
- Removed-only items can return on reimport.

---

## 18. Offline / Local-First / Sync

Main files:

- `utils/localStore.js`
- `utils/sync.js`
- `utils/syncStatus.js`
- `utils/taskManager.js`
- `utils/rhythmManager.js`
- `utils/taskStore.js`
- `utils/rhythmStore.js`
- `app/_layout.tsx`

Product intent:

DROME should stay useful with weak or no network. User actions should not disappear.

Local-first flow:

```txt
write local item
enqueue sync operation
try sync if online
if offline/fails:
  keep pending operation
  retry later
```

Sync triggers:

- App open/auth ready.
- Reconnect after offline.
- Manual/dev force sync.
- Background sync foundation if supported.

Conflict principles:

- Preserve local user action.
- Do not overwrite pending local changes with stale cloud data.
- Completion/deletion should win over stale active remote state.
- Use timestamps where reliable.
- Preserve `local_id`, `remote_id`, `sync_status`, `source`, `due_date`, `due_time`, `type`.

Debug helper:

- `getDevSyncDebugSnapshot()` reports counts without private content.

Common mistakes:

- Running multiple sync loops at once without a mutex.
- Restoring cloud rows and duplicating local rows.
- Letting deleted/completed rows reappear.
- Logging full task titles or Brain Dump text.
- Treating Supabase as the only truth during app startup.

Manual certification is documented in:

- `docs/offline-sync-certification.md`

Minimal certification checklist:

- Airplane mode create task.
- Offline edit twice.
- Offline complete.
- Offline delete/archive.
- Offline rhythm create/complete.
- Reopen offline.
- Reconnect.
- Confirm no duplicates.
- Confirm queue drains.
- Confirm Home next action is correct.
- Confirm reminders do not duplicate.

---

## 19. Android Widget

Main files:

- `plugins/withAndroidQuickCaptureWidget.js`
- `utils/widgetSnapshot.js`
- `utils/widgetHeadlessTask.js`
- `app/_layout.tsx`
- `app/widget-action.jsx`
- `index.js`

Current widget model:

- Android home screen widget.
- User-facing label/copy is execution-focused, not Quick Capture-first.
- Shows:
  - DROME
  - next action title
  - due/context text
  - today progress bar
  - progress text
  - Done
  - Lock In

Snapshot model:

```txt
Home currentTask
  -> JS widget snapshot helper
  -> Android native module
  -> SharedPreferences
  -> AppWidgetProvider reads SharedPreferences
  -> RemoteViews redraw
```

Home current action is the widget display source of truth.

Refresh rules:

- Home with currentTask can replace widget task.
- Non-Home refreshes should update progress only or preserve previous task.
- Widget Done should not compute a wrong next task. It completes safely and lets Home refresh the next selected task.

Done action:

- Should not complete task in native Java.
- Silent Android path starts Headless JS.
- Headless JS resolves user/task, calls `completeTask()`, then refreshes widget.
- Fallback route exists for safety.

Lock In action:

- Opens Flow State with `taskId`.
- Premium gating remains in Flow State.

Native persistence:

- SharedPreferences store widget snapshot.
- Final snapshot writes use synchronous commit where required to avoid transient race.

Common mistakes:

- Letting widget choose `queue[0]` instead of Home current action.
- Completing directly in Java and bypassing lifecycle.
- Leaving transient "Done" state stuck.
- Breaking Quick Capture deep links while changing widget links.

Manual tests:

- Rebuild Android dev build.
- Add "DROME Next Action" widget.
- Open Home; widget shows exact Home task.
- Background/foreground; widget does not switch to another task.
- Tap Done; app UI should not open for silent path, task completes through JS, widget clears/updates.
- Tap Lock In; Flow State opens with task selected.
- Quick Capture deep links still work.

---

## 20. Premium / RevenueCat / Entitlements

Main files:

- `utils/subscription.js`
- `app/paywall.jsx`
- `app/flow-state.jsx`
- CIRCLE utilities/screens where private hosting is gated.
- `supabase/functions/revenuecat-webhook/index.ts`
- `supabase/migrations/*_revenuecat_entitlements.sql`
- `supabase/functions/_shared/aiSecurity.ts`

Premium areas:

- Flow State.
- CIRCLE private hosting.
- AI higher limits.
- Focus sounds if gated in current UX.
- Other premium-only surfaces where explicitly implemented.

Client-side premium:

- Used for UX gating and paywall display.
- Reads RevenueCat where available.
- Reads Supabase entitlement/admin fallback.
- Must not be trusted for server AI rate limits.

Server-side entitlement:

- RevenueCat webhook writes `user_entitlements`.
- AI Edge Functions check entitlement server-side.
- `users.subscription` is legacy/admin fallback.
- Hard inactive RevenueCat events downgrade snapshot so legacy fallback does not keep expired premium alive.

RevenueCat webhook:

- Uses webhook secret.
- Stores audit event, not raw full payload.
- Premium grant requires:
  - matching RevenueCat entitlement id, or
  - if entitlement ids are missing, product id is explicitly listed in `REVENUECAT_PREMIUM_PRODUCT_IDS`.
- TEST events never grant premium.
- Unknown events return 200 after audit storage.

Required server env vars:

- `REVENUECAT_WEBHOOK_SECRET`
- `REVENUECAT_PREMIUM_ENTITLEMENT_ID`
- `REVENUECAT_PREMIUM_PRODUCT_IDS`
- `SUPABASE_SERVICE_ROLE_KEY`

Common mistakes:

- Trusting `body.is_premium` from client.
- Trusting `body.user_id` from client.
- Treating RevenueCat unavailable as crash.
- Gating only in UI while direct route bypasses premium.
- Keeping expired RevenueCat users premium through legacy fallback.

Manual tests:

- Admin-granted premium enters Flow State.
- Free user direct-routes to Flow State and sees gate.
- Premium/admin hosts private CIRCLE.
- Free user cannot host private CIRCLE if that is the intended rule.
- RevenueCat TEST event is stored but does not grant premium.
- Sandbox purchase grants entitlement after webhook deploy/config.

---

## 21. AI / Edge Functions / Security

Main files:

- `utils/aiClient.js`
- `utils/aiSecurity.js`
- `supabase/functions/_shared/aiSecurity.ts`
- `supabase/functions/_shared/anthropic.ts`
- `supabase/functions/ai-brain-dump/index.ts`
- `supabase/functions/get-breakdown/index.ts`
- `supabase/functions/parse-rhythm/index.ts`
- `supabase/functions/analyze-attachment-dump/index.ts`
- `supabase/functions/transcribe-voice-dump/index.ts`

AI features:

- Brain Dump AI.
- Break It Down.
- Rhythm parsing.
- Attachment/voice paths where enabled.

Important architecture:

```txt
App
  -> direct fetch Edge Function
  -> headers: apikey anon key + Authorization user JWT
  -> Edge Function with --no-verify-jwt
  -> internal validateAuthenticatedUser(req)
  -> server entitlement/rate limit
  -> Anthropic
  -> structured response
```

Why `--no-verify-jwt`:

- Supabase gateway JWT verification was rejecting before function code ran.
- Functions still require and validate user Bearer token internally.
- This does not make AI public because internal auth rejects missing/invalid JWTs.

Security helpers:

- Sanitize user text.
- Detect prompt injection patterns.
- Validate lengths.
- Rate-limit per authenticated user/feature/plan.
- Record usage without raw prompt text.
- Build safe prompts with user content delimited.

Feature names:

- `brain_dump_ai`
- `breakdown_ai`
- `rhythm_ai`

Rate limits:

- Free quota lower.
- Premium quota higher.
- Plan derived server-side.

Client fallback:

- `rate_limited` -> local/template fallback and friendly message.
- `auth_error` -> sign-in message and fallback where safe.
- downstream/Anthropic error -> unavailable message and fallback.

Do not log:

- API keys.
- access tokens.
- raw task title where avoidable.
- raw Brain Dump text.
- private commitments.
- emails/invite codes/location coordinates.

Common mistakes:

- Calling Claude from the app.
- Passing service role key to client.
- Trusting client `is_premium`.
- Letting AI failure block calendar import or Brain Dump fallback.
- Showing raw Edge Function errors to users.

Deploy commands:

```bash
supabase functions deploy ai-brain-dump --no-verify-jwt
supabase functions deploy get-breakdown --no-verify-jwt
supabase functions deploy parse-rhythm --no-verify-jwt
supabase functions deploy analyze-attachment-dump
supabase functions deploy transcribe-voice-dump
```

Manual tests:

- Logged-in premium/admin user Brain Dump AI.
- Logged-in premium/admin Break It Down.
- Free user reaches free quota then gets `rate_limited`.
- Client sending fake premium/user_id cannot bypass.
- Missing/offline provider falls back locally.

---

## 22. CIRCLE

Main files:

- `app/circle.jsx`
- `app/circle-room.jsx`
- `utils/circle.js` or related circle utilities if present.
- Supabase CIRCLE migrations.

Product intent:

CIRCLE is DROME's quiet accountability/body-doubling layer. It should feel supportive, not competitive or punitive.

Current conceptual support:

- Public/private rooms.
- Join/leave flow.
- Host/member roles.
- Receipts/share where implemented.
- Premium/private hosting gate where implemented.

Security/product rules:

- User cannot join same CIRCLE twice.
- User cannot modify rooms they do not own/host.
- Repeated taps should not create duplicate rooms/memberships.
- Offline/no-network should not crash.
- Invite codes and commitments are private; do not log/track them.

Common mistakes:

- Letting UI-only premium gate protect private hosting.
- Creating duplicate memberships.
- Showing guilt/accountability as punishment.
- Building chat/video/realtime complexity before current layer is certified.

Manual tests:

- Open CIRCLE.
- Premium/admin creates CIRCLE.
- Repeat create tap; no duplicate.
- Free hosting behavior matches premium rule.
- Join/leave works.
- Reopen app; state persists.
- Offline/network failure does not crash.

---

## 23. iOS Status / Skipped Native Work

This section is mandatory because DROME has Android native foundation that can be mistaken for cross-platform completion.

Current iOS status:

- Core Expo/React Native app should build for iOS subject to native dependencies and config.
- Quick Capture deep links are cross-platform conceptually.
- iOS Shortcut support is planned but not fully certified as a native shortcut workflow.
- iOS widget is not built.
- iOS Share Sheet extension is not built.
- iOS Lock Screen widget is not built.
- iOS real-device calendar/notification/location behavior needs certification.
- RevenueCat iOS purchase flow needs App Store / sandbox validation.

Skipped native work:

- WidgetKit extension.
- App Groups/shared container.
- iOS Share Extension.
- iOS Siri Shortcut/App Intent.
- Apple Calendar write-back.
- Background geofencing.

Important:

Do not pretend Android widget work covers iOS widgets. iOS widgets require separate native architecture and build configuration.

Safe iOS-first future path:

1. Certify normal app routes and deep links.
2. Add iOS Shortcut that opens `drome://quick-capture?text=...`.
3. Later design WidgetKit/App Intent with explicit App Group storage.
4. Only then consider Share Extension.

---

## 24. Privacy / Logging Rules

DROME handles sensitive personal intent. Treat it with care.

Never log or track:

- Raw Brain Dump text.
- Full task titles in analytics.
- CIRCLE commitments.
- Invite codes.
- Emails.
- Calendar descriptions/notes/attendees/meeting links.
- Exact location coordinates.
- API keys.
- User access tokens.
- Service role keys.

Acceptable debug logs in development:

- Counts.
- Boolean flags.
- Short ids where necessary.
- Source labels.
- Feature names.
- Status/error type.
- Lengths, not content.

Analytics should use aggregate properties:

- pending count bucket.
- has peak hours true/false.
- prewarm count.
- source type.
- plan free/premium.
- feature name.

Product privacy boundaries:

- Calendar items stay local-first unless user converts them.
- Nearby reminders are opt-in.
- AI should receive only the current text needed for the requested AI operation, never broad private history unless explicitly designed/consented later.
- External capture should not auto-save without user review.

---

## 25. Production / Beta Readiness

See also:

- `docs/production-beta-readiness.md`
- `docs/build-checkpoint.md`
- `docs/offline-sync-certification.md`
- `docs/revenuecat-webhook.md`

Production-ready by code review:

- Manual task input.
- Brain Dump with fallback.
- Home execution selection.
- All Tasks review visibility.
- Task/rhythm local-first lifecycle.
- Calendar Import Review v1 by code review.
- AI auth/entitlement hardening by code review.
- RevenueCat webhook by code review.
- Notification/smart reminder code paths by code review.
- Offline/sync support helpers by code review.

Requires fresh native build:

- Android widget.
- Android share capture/file intake.
- Calendar permission config.
- Location permission config.
- Notification native behavior.
- Audio/focus sounds.
- Sentry native config.

Requires Supabase deploy:

```bash
supabase db push
supabase functions deploy ai-brain-dump --no-verify-jwt
supabase functions deploy get-breakdown --no-verify-jwt
supabase functions deploy parse-rhythm --no-verify-jwt
supabase functions deploy analyze-attachment-dump
supabase functions deploy transcribe-voice-dump
supabase functions deploy revenuecat-webhook --no-verify-jwt
```

Requires dashboard setup:

- Supabase secrets.
- RevenueCat webhook URL/secret.
- RevenueCat entitlement/product ids.
- App Store / Play Store product mapping.
- Push notification credentials for production.
- Sentry project.
- PostHog project.

Experimental / needs real-device certification:

- Android Share/File Intake.
- Android widget silent Done on device/build variants.
- Offline sync airplane-mode certification.
- RevenueCat sandbox purchase/webhook.
- iOS native behavior.

---

## 26. Debugging Playbooks

### Home shows wrong or random task

Check:

1. Is the task active, actionable, and not completed/deleted?
2. Is a due rhythm being merged?
3. Is `selectCurrentExecutionAction` choosing focused/smart/alternate?
4. Are duplicate identities collapsing correctly?
5. Is widget snapshot replacing Home's current task from a non-Home refresh?

Do not fix by hiding tasks. Find the selector input mismatch.

### All Tasks flickers empty

Check:

1. Does `/tasks` use `getTaskReviewItems`?
2. Is any old `getActiveQueue` loader still setting task state?
3. Is empty state gated by `hasLoaded`?
4. Is an older async request overwriting a newer one?
5. Are future tasks grouped as Upcoming?

### Brain Dump saves but tasks not visible

Check:

1. Did draft save return a valid id?
2. Was `source` preserved?
3. Is task status active?
4. Is All Tasks review loader showing it?
5. Is Home excluding it because it is non-actionable/future? That may be expected.

### AI says unavailable

Check:

1. Client direct fetch sends user JWT.
2. Edge function deployed with `--no-verify-jwt`.
3. Internal auth logs show user validation success.
4. Server entitlement lookup returns free/premium.
5. Rate limit result is allowed.
6. Anthropic key exists server-side.
7. UI maps `rate_limited`, `auth_error`, `ai_unavailable` distinctly.

### Calendar import shows nothing

Check:

1. Calendar permission status.
2. Expo Calendar API method availability.
3. Readable calendars count.
4. Date window.
5. Event count from `getEventsAsync`.
6. Normalized item count.
7. Duplicate/converted filtering.
8. Staged local count.
9. UI active item count.
10. AI planning must not block import.

### Widget and Home mismatch

Check:

1. Did Home write currentTask snapshot?
2. Did a non-Home refresh replace task with queue[0]?
3. Is refresh mode progress-only vs replace-task?
4. Is completed widget task cleared?
5. Does Lock In use the same taskId shown?

### Android Share opens Home instead of capture

Check:

1. Initial URL flow should not consume Android share.
2. Auth-ready flow consumes share.
3. Native pending SharedPreferences payload exists.
4. JS routes via intake router.
5. Pending payload not already marked handled.

### Sync duplicates after reconnect

Check:

1. Sync queue duplicate guard.
2. Local `remote_id` mapping.
3. Restore merge timestamp comparison.
4. Pending local changes not overwritten.
5. Soft-deleted local records not restored from stale cloud.

### Notifications fire stale item

Check:

1. Completion/delete cancels reminder identifiers.
2. Due time edit cancels old reminder before scheduling new one.
3. Scheduled ids are stable.
4. Reopen/app-open scheduling is idempotent.

---

## 27. Manual QA Master Checklist

### Fresh App / Auth

- Fresh install onboarding.
- Existing user login.
- Profile/DROME name confirmation.
- Logout/re-login does not leak previous user's data.

### Tasks

- Manual task input.
- Edit task fields.
- Complete task.
- Later/defer task.
- Delete/remove task.
- Reopen app; states persist.

### Brain Dump

- Online AI Brain Dump.
- Offline fallback Brain Dump.
- Multi-item input.
- Recurring/rhythm input.
- Mixed task + rhythm input.
- Vague input does not create junk.

### Home

- Shows one next action.
- Does not show backlog.
- Complete moves to next sensible action.
- Later/defer is calm.
- Due rhythm can surface.
- No completed/deleted task appears.

### All Tasks

- Saved tasks visible.
- Future/morning tasks under Upcoming.
- No flicker to empty.
- Due rhythms separate.
- Completed rhythm not shown as due.

### Flow State

- Premium/admin enters from Home.
- Direct route with taskId respects gate.
- Free user sees gate.
- Exit does not complete.
- Complete completes once.
- Focus sound stops.

### Rhythms

- Create rhythm.
- Due rhythm appears at correct time.
- Complete due rhythm once.
- Reopen no duplicate.

### Calendar Import

- Permission request after opt-in.
- 14/30/60/90 day windows.
- First Exam alone -> study/prep suggestion.
- Study + First Exam -> covered anchor, no duplicate prep.
- Add one.
- Select all.
- Removed-only can reappear on reimport.

### Notifications

- Permission request.
- Permission denied no crash.
- Test notification.
- Due task notification includes title.
- Nearby notification includes title.
- Tap opens app.
- Completing task prevents stale reminder.

### Nearby

- Toggle off means nothing runs.
- Deny permission no crash.
- Enable opt-in persists.
- Matching task gets calm nearby copy.
- Completed task no longer triggers.

### External Capture

- Quick Capture deep link cold start.
- Quick Capture deep link already-open app.
- Android share text/link.
- Android share simple text file.
- Android share multi-line file.
- Unsupported file no crash.

### Android Widget

- Fresh native build.
- Add widget.
- Widget shows Home task.
- Progress moves.
- Done completes through JS.
- Lock In opens Flow State with task.
- Fallback state honest.

### Premium / RevenueCat

- Paywall opens/closes.
- Restore purchases.
- Admin premium.
- RevenueCat sandbox purchase.
- Webhook TEST event.
- Expiration/downgrade.

### Offline / Sync

- Airplane mode create task.
- Offline edit twice.
- Offline complete.
- Offline delete.
- Offline rhythm create/complete.
- Reopen offline.
- Reconnect.
- No duplicates.
- Queue drains.

### CIRCLE

- Open CIRCLE.
- Premium/admin create/host.
- Free hosting behavior.
- Join/leave.
- No duplicate membership.
- Offline/no-network no crash.

---

## 28. Do Not Break Again Rules

1. Home is not All Tasks.
2. All Tasks must not use Home execution queue as source.
3. Do not clear visible review lists during refresh.
4. Latest async load wins.
5. Home current action is widget display source of truth.
6. Widget Done must use JS lifecycle, not native direct mutation.
7. Flow State route must not bypass premium gate.
8. AI Edge Functions must validate user internally.
9. AI server must not trust client `user_id` or `is_premium`.
10. AI failure must not break local fallback.
11. Calendar import must not depend on AI.
12. Calendar import is review-first.
13. Calendar import must not read/store descriptions, attendees, meeting links, or exact locations by default.
14. Nearby reminders are opt-in.
15. Do not log private content.
16. Do not expose "session" in user-facing copy.
17. Do not auto-hide/delete/archive stale tasks.
18. Do not create duplicate rhythm tasks.
19. Sync must preserve local pending user actions.
20. RevenueCat webhook hard inactive events must not leave legacy premium snapshot active.

---

## 29. Glossary

Action:

A concrete thing the user can do.

Next action:

The one thing DROME currently recommends on Home.

Task:

A saved action item.

Rhythm:

A recurring action/routine.

Due rhythm:

A rhythm that is ready to be acted on today/now, represented as a virtual execution item.

Flow State:

Premium deliberate lock-in mode for one task.

Work period:

A focused stretch of work. Use this instead of user-facing "session."

Window:

A useful time/opportunity to act.

Re-entry:

The mechanic for helping the user return after interruption.

Brain Dump:

Messy natural input that DROME turns into drafts.

Quick Capture:

Minimal outside-app action capture route.

External Capture:

Shared/deep-linked/shortcut input from outside the app.

CIRCLE:

Quiet accountability/body-doubling layer.

Local-first:

Write to device first, sync later.

Sync queue:

Local list of operations waiting to reach Supabase.

Entitlement:

Premium access state, especially RevenueCat-managed `user_entitlements`.

Covered anchor:

A calendar commitment that already has related support/prep found, so DROME should not duplicate prep.

---

## 30. Future Roadmap Notes

Near-term:

- Real-device offline/sync certification.
- RevenueCat sandbox webhook certification.
- Android widget certification across build variants.
- Android Share/File Intake real-device certification.
- iOS build certification.
- Production coach mark polish.

Next feature candidates:

- iOS Shortcut Quick Capture.
- Safer production Calendar conversion actions for reminders/windows.
- Optional AI calendar planning through server-side Edge Function only.
- Widget improvements after Android v5 is certified.
- Share Sheet after external capture foundation is stable.
- More behavioral profile personalization.
- Better task/rhythm edit flows.

Later:

- iOS WidgetKit.
- Apple/Google calendar integrations beyond device import.
- Google Tasks API.
- Optional write-to-calendar.
- Voice Brain Dump production hardening.
- Advanced shields.
- Local classifier/TFLite.
- Shareable insights/cards.

Avoid for now:

- Full calendar app views.
- Two-way calendar sync without review.
- Background geofencing.
- Auto-archiving stale tasks.
- Streak-pressure mechanics.
- In-app Quick Capture as a central task-manager button.

---

## 31. Claude Design Guardrails

Use this section when asking Claude Code or another design agent to polish DROME.

Core visual direction:

- Dark premium interface.
- Minimal Apple-like spacing.
- Calm, focused, emotionally intelligent.
- One clear next action.
- No stressful backlog feeling.

Product guardrails:

- DROME is an execution app, not a task manager.
- Home should not turn into a list.
- All Tasks can be comprehensive, but not frantic.
- No guilt/shame/punishment copy.
- Do not use "session" user-facing.
- Do not auto-hide/delete/archive stale tasks.

Component guidance:

- Prefer clear hierarchy over decorative complexity.
- Use icons for recognizable actions.
- Keep cards simple; avoid cards inside cards.
- Buttons need stable dimensions so text does not squeeze.
- Loading/empty/error states should be calm and specific.
- Avoid vague "something went wrong" where a friendly cause is known.

When polishing Home:

- Current action title must dominate.
- Primary CTA must be obvious.
- Momentum/window text should support action, not score the user.
- Due rhythm label should be subtle and clear.

When polishing All Tasks:

- Trust and scanability matter more than style.
- Upcoming should be visible.
- Empty state must not appear during loading.

When polishing Calendar Import:

- Use "calendar items," not just "events."
- Review-first copy.
- Do not imply everything will sync/import automatically.

---

## 32. Founder Code Walkthrough Appendix

This appendix explains major files in beginner-friendly terms.

### `app/_layout.tsx`

Purpose:

- Root coordinator for the app.
- Initializes auth-aware systems, deep links, notifications, sync, RevenueCat, external capture, and widget actions.

Key imports:

- Expo Router for navigation.
- Auth context.
- Sync helpers.
- Notification helpers.
- Quick/external capture helpers.
- Task completion for widget Done.

Main logic:

```txt
on app start
  -> wait for auth/profile state
  -> restore cloud data safely
  -> initialize sync listeners
  -> initialize notifications
  -> process initial deep link
  -> after auth ready, consume Android share intent
```

Common mistakes:

- Consuming Android share too early.
- Routing to a fake path like `/widget-action` after already handling it.
- Completing widget tasks without using `completeTask`.
- Logging tokens/content.

Manual tests:

- Cold-start quick capture link.
- Cold-start Android share.
- Widget Done.
- Widget Lock In.
- Normal app open.

### `app/(app)/index.jsx`

Purpose:

- Home execution screen.
- Selects and displays one current action.

Key imports:

- `getExecutionQueue`, `completeTask`, `skipTask`.
- `selectCurrentExecutionAction`.
- `getDueRhythmExecutionItems`.
- `refreshWidgetSnapshotForUser`.

Main logic:

```txt
load execution candidates
merge due rhythms
score/select current action
render selected action
write widget snapshot from currentTask
```

Common mistakes:

- Adding a backlog list.
- Letting non-Home code overwrite widget task.
- Not filtering completed/deleted items.

Manual tests:

- Home current task matches widget.
- Complete/defer works.
- Due rhythm appears when due.
- Lock In opens Flow State.

### `app/tasks.jsx`

Purpose:

- All Tasks / Task Manager review screen.

Key imports:

- `getTaskReviewItems`.
- `getRhythms`.
- `getDueRhythmExecutionItems`.

Main logic:

```txt
fetch review tasks and due rhythms
guard latest request
set normalTasks and dueRhythms separately
group normal tasks into ready/upcoming
render empty only after hasLoaded
```

Common mistakes:

- Using execution queue.
- Clearing list during refresh.
- Letting rhythm loader overwrite tasks.

Manual tests:

- Saved Brain Dump tasks stay visible.
- Future tasks under Upcoming.
- No flicker to empty.

### `app/input.jsx`

Purpose:

- Manual task input.

Expected save path:

```txt
user enters clear action
  -> build task draft
  -> create through task manager/store
  -> source manual_input
```

Common mistakes:

- Creating a parallel save system.
- Forgetting local-first behavior.

Manual tests:

- Create manual task online/offline.
- Verify All Tasks and Home.

### `app/brain-dump.jsx`

Purpose:

- Messy input to task/rhythm drafts.

Key imports:

- AI client.
- task/rhythm draft save helpers.
- duplicate context helpers.

Main logic:

```txt
submit text
  -> AI if allowed
  -> fallback if needed
  -> show drafts
  -> save selected drafts
```

Common mistakes:

- Removing fallback.
- Logging raw dump.
- Duplicating save on repeated tap.

Manual tests:

- Multi-item input.
- Recurring input.
- Offline fallback.

### `app/quick-capture.jsx`

Purpose:

- Minimal one-action capture route.

Key imports:

- Quick capture payload helpers.
- Task creation helper.
- Auth/router.

Main logic:

```txt
read route params or pending payload
prefill input
user edits
save as task
return Home
```

Common mistakes:

- Auto-saving.
- Losing pending capture through auth redirect.
- Saving empty text.

Manual tests:

- Deep links with and without text.
- Android share routed to Quick Capture.
- Offline save.

### `utils/quickCapture.js`

Purpose:

- Normalize external capture payloads and store pending capture safely.

Main functions:

- `normalizeDraftText`
- `sanitizeSource`
- `normalizeQuickCapturePayload`
- `parseQuickCaptureDeepLink`
- pending capture helpers.

Beginner logic:

```txt
take messy route/share data
trim text
cap length
normalize source
store if auth/navigation cannot handle it yet
```

Common mistakes:

- Allowing invalid source fallback.
- Dropping special characters.

### `utils/intakeRouter.js`

Purpose:

- Decide whether external capture should go to Quick Capture or Brain Dump.

Main logic:

```txt
if file unsupported -> Brain Dump unsupported path
if multiple list-like lines -> Brain Dump
if one short action/link -> Quick Capture
else -> Brain Dump or Quick Capture based on heuristics
```

Common mistakes:

- Logging raw external text.
- Marking pending intake handled before route succeeds.

### `plugins/withAndroidShareCapture.js`

Purpose:

- Expo config plugin that adds Android Share Sheet support.

Native pieces:

- Intent filter for `ACTION_SEND` and `text/plain`.
- Native module for consuming share intents.
- SharedPreferences pending share cache.
- Safe file text extraction for text-like files.

Common mistakes:

- Raw accidental text in plugin file.
- Consuming the share before JS is ready.
- Not surviving Metro/dev-client reload.
- Passing null to `putString` unsafely.

Manual tests require fresh Android build.

### `app/flow-state.jsx`

Purpose:

- Premium lock-in mode for one task.

Main logic:

```txt
read taskId
check premium
load tasks
match task
start focused mode
stop sounds/cleanup on exit
```

Common mistakes:

- Premium bypass.
- Random task selection if id missing.
- Sound cleanup failure.

### `utils/flowState.js`

Purpose:

- Store/restore Flow State lifecycle state.

Use carefully:

- Avoid duplicate active records.
- Do not mark complete unless user explicitly completes.

### `utils/taskManager.js`

Purpose:

- Central task lifecycle and execution queue manager.

Main exports:

- `createTask`
- `createTasks`
- `updateTask`
- `deleteTask`
- `completeTask`
- `skipTask`
- `getExecutionQueue`
- `getTaskReviewItems`
- `getActiveQueue`
- `selectNextTask`

Beginner logic:

```txt
Task manager is the front desk.
It normalizes task requests, writes local records, queues sync, and keeps behavior consistent.
```

Common mistakes:

- Bypassing it and writing directly to storage/Supabase.
- Using execution queue for review UI.
- Forgetting reminder cleanup after completion/delete.

### `utils/taskStore.js`

Purpose:

- Lower-level task draft/storage utilities.

Use:

- When converting reviewed drafts into tasks.
- Prefer established draft shape.

Common mistake:

- Passing wrong draft shape and then marking calendar/Brain Dump item converted anyway.

### `utils/localStore.js`

Purpose:

- Generic local storage layer over AsyncStorage.

Main exports:

- collection names.
- local id creation.
- get/save/update/soft-delete local item.
- sync queue operations.

Beginner logic:

```txt
LocalStore is DROME's notebook.
Sync later copies notebook changes to Supabase.
```

Common mistakes:

- Mutating arrays without saving.
- Not preserving local/remote ids.

### `utils/sync.js`

Purpose:

- Process local sync queue and restore cloud data safely.

Main logic:

```txt
if already syncing, reuse current promise
if offline, keep queue
process pending ops
restore cloud rows
merge without overwriting pending local edits
```

Common mistakes:

- Starting concurrent sync loops.
- Cloud overwriting local pending action.
- Restoring deleted/completed stale rows.

### `utils/syncStatus.js`

Purpose:

- Report sync state and dev debug counts.

Use:

- Profile/dev tools.
- Offline certification.

Do not log private task content.

### `utils/currentActionSelector.js`

Purpose:

- Select the current Home action from candidates.

Main idea:

```txt
respect focused/smart selection
exclude completed identity
dedupe equivalent ids
pick best available action
```

Common mistake:

- Comparing only `id`.

### `utils/executionEngine.js`

Purpose:

- Score candidate tasks/rhythms for execution.

Inputs:

- actionability.
- difficulty.
- due timing.
- momentum.
- category skip rates.
- behavioral profile.
- rhythm urgency.

Common mistakes:

- Hiding tasks forever due to skip rate.
- Making easy tasks always dominate important work.
- Adding AI calls here.

### `utils/rhythmManager.js`

Purpose:

- Rhythm lifecycle: create, update, complete due rhythm, progress.

Common mistakes:

- Duplicating due instances.
- Forgetting source.
- Completing same due key twice.

### `utils/rhythmDue.js`

Purpose:

- Due calculation and virtual rhythm execution item conversion.

Use:

- Home due rhythm merge.
- All Tasks due rhythm section.

Common mistake:

- Treating virtual rhythm as a real task row.

### `utils/notifications.js`

Purpose:

- Notification permissions, channels, scheduling, actions, deep link response, reminder cleanup.

Common mistakes:

- Vague notification text.
- Missing categoryIdentifier for Android action buttons.
- Duplicate scheduled notifications.
- Stale reminders after completion.

### `utils/smartReminders.js`

Purpose:

- Choose/schedule reminders at useful moments.

Main logic:

```txt
find candidates
score actionability/due/profile/cooldown
schedule with stable id
avoid spam
```

Common mistakes:

- Scheduling on every app open without idempotence.
- Reminding non-actionable tasks as ready.

### `utils/locationContext.js`

Purpose:

- Opt-in nearby reminder matching.

Main logic:

```txt
if enabled and permission ok
  get foreground location/context
  infer task place categories
  choose best candidate
  send calm task-specific notification
```

Common mistakes:

- Storing coordinates.
- Running when toggle off.
- Reminding completed tasks.

### `app/calendar-import.jsx`

Purpose:

- Calendar Import Review UI.

Main logic:

```txt
import/stage items
show suggestions
select items
add confirmed DROME items
mark converted only after valid id
```

Common mistakes:

- Selection tied to addability in a way that disables checkboxes.
- User forced to choose type because classification missing.
- Bulk-add covered anchors.

### `utils/calendarImport.js`

Purpose:

- Device calendar permission/import/staging.

Main logic:

```txt
request permission after opt-in
read upcoming slice
normalize safe fields
dedupe by provider/calendar/item/start/type
stage locally
apply rule-based suggestions
```

Common mistakes:

- Reading/storing private notes/locations.
- AI failure blocking import.
- Wrong Expo Calendar API import style after SDK changes.

### `utils/calendarConversionRules.js`

Purpose:

- Rule-based conversion suggestions and anchor/support model.

Common rules:

- Exam/test -> study/prep task.
- Assignment/deadline -> task.
- Recurring gym/class/practice -> rhythm.
- Birthday -> social reminder/task.
- Busy/holiday/unavailable -> noise unless action clear.

Common mistakes:

- Duplicate prep for supported anchor.
- Treating generic busy blocks as tasks.

### `utils/widgetSnapshot.js`

Purpose:

- JS bridge for Android widget snapshot.

Main logic:

```txt
build snapshot
if Android native module available:
  write SharedPreferences via native bridge
  trigger widget update
else:
  fallback AsyncStorage/dev warning
```

Common mistakes:

- Non-Home refresh replacing task.
- AsyncStorage-only expectation for native widget.
- Progress formula mismatch.

### `utils/widgetHeadlessTask.js`

Purpose:

- Android Headless JS task for silent widget Done.

Main logic:

```txt
receive taskId
resolve user
resolve task identity
completeTask(taskId, userId)
refresh/clear widget snapshot
write debug result
```

Common mistakes:

- Supabase session missing in headless mode.
- Completing random task if id missing.
- No durable debug result.

### `plugins/withAndroidQuickCaptureWidget.js`

Purpose:

- Expo config plugin for Android execution widget native files.

Generates/updates:

- AppWidgetProvider.
- widget layouts/drawables/XML.
- native snapshot module/package.
- action receiver/service for Headless JS.
- manifest entries.

Common mistakes:

- Completing task in Java.
- RemoteViews layout pretending to support text input.
- Widget copy still saying "Capture."

### `utils/subscription.js`

Purpose:

- Client premium status helper.

Main logic:

```txt
try RevenueCat where supported
read Supabase entitlement/admin fallback
cache status
return UX premium boolean
```

Common mistakes:

- Assuming RevenueCat is available in Expo Go/web.
- Treating client premium as server authority.

### `supabase/functions/revenuecat-webhook/index.ts`

Purpose:

- Server webhook that syncs RevenueCat premium into Supabase.

Main logic:

```txt
verify webhook secret
parse event
derive entitlement state conservatively
write user_entitlements
sync legacy users.subscription snapshot
store audit event
return 200 for known/unknown safely
```

Common mistakes:

- Granting premium on missing entitlement id without product whitelist.
- Not downgrading hard inactive events.
- Storing full raw webhook payload.

### `utils/aiClient.js`

Purpose:

- Client AI request helper.

Main logic:

```txt
get current Supabase session
if no token -> auth_error fallback
direct fetch Edge Function
headers: content-type, apikey anon, Authorization user JWT
normalize response/error
```

Common mistakes:

- Using service role key in client.
- Using `supabase.functions.invoke` if it overwrites Authorization in this setup.
- No fallback.

### `supabase/functions/_shared/aiSecurity.ts`

Purpose:

- Shared server-side AI auth, validation, plan, rate limit, usage helpers.

Main logic:

```txt
extract Bearer token
validate via Supabase Auth REST /auth/v1/user
derive userId
lookup plan server-side
check usage table
record usage
sanitize input
```

Common mistakes:

- Trusting client user_id.
- Trusting client is_premium.
- Logging token/user text.

### `supabase/functions/_shared/anthropic.ts`

Purpose:

- Shared Claude/Anthropic calling helper.

Common mistakes:

- Moving API key client-side.
- Using invalid model without fallback/error handling.

### `supabase/functions/ai-brain-dump/index.ts`

Purpose:

- Brain Dump AI parser.

Must:

- Authenticate user.
- Derive plan.
- Rate-limit `brain_dump_ai`.
- Sanitize input.
- Return structured result or structured error.

### `supabase/functions/get-breakdown/index.ts`

Purpose:

- AI task breakdown.

Must:

- Authenticate user.
- Rate-limit `breakdown_ai`.
- Use behavioral profile summary only as safe context.
- Avoid guilt copy.

### `supabase/functions/parse-rhythm/index.ts`

Purpose:

- AI rhythm parsing.

Must:

- Authenticate user.
- Rate-limit `rhythm_ai`.
- Validate short rhythm input.

### `app/circle.jsx` and `app/circle-room.jsx`

Purpose:

- CIRCLE lobby/room flows.

Main concepts:

- Create room.
- Join room.
- Leave room.
- Role checks.
- Receipts.

Common mistakes:

- Duplicate join/create from repeated taps.
- Free host bypass if private hosting gated.
- Logging commitments/invites.

### `app/paywall.jsx`

Purpose:

- Premium gate/paywall.

Common mistakes:

- Blocking all users if RevenueCat unavailable.
- Confusing admin premium with RevenueCat active state.
- Not supporting restore where expected.

---

## 33. Mermaid Flowchart Appendix

### Task Save and Sync

```mermaid
flowchart TD
  Draft["Task Draft"] --> Normalize["Normalize Draft"]
  Normalize --> Local["Save Local Pending Task"]
  Local --> Queue["Enqueue create_task"]
  Queue --> UI["Return Task To UI Immediately"]
  Queue --> Online{"Online?"}
  Online -->|Yes| Supabase["Write To Supabase"]
  Online -->|No| Pending["Keep Pending"]
  Supabase --> Synced["Mark Local Synced"]
  Pending --> Retry["Retry On Reconnect/App Open"]
```

### Home Selection

```mermaid
flowchart TD
  Tasks["Active Tasks"] --> Candidates["Execution Candidates"]
  Rhythms["Due Rhythms"] --> Candidates
  Profile["Behavioral Profile"] --> Score["Score/Rank"]
  Momentum["Momentum"] --> Score
  Candidates --> Score
  Score --> Selector["Current Action Selector"]
  Selector --> Home["Home Shows One Action"]
  Home --> Widget["Widget Snapshot"]
```

### Brain Dump

```mermaid
flowchart TD
  Text["Messy Text"] --> AI{"AI Available/Allowed?"}
  AI -->|Yes| Edge["AI Edge Function"]
  AI -->|No| Fallback["Local Parser"]
  Edge --> Good{"Valid Result?"}
  Good -->|Yes| Drafts["Draft Review"]
  Good -->|No| Fallback
  Fallback --> Drafts
  Drafts --> Save["Save Selected"]
  Save --> Tasks["Tasks"]
  Save --> Rhythms["Rhythms"]
```

### Calendar Import

```mermaid
flowchart TD
  OptIn["User Taps Import"] --> Permission["Request Calendar Permission"]
  Permission --> Read["Read Upcoming Calendar Items"]
  Read --> Normalize["Normalize Safe Fields"]
  Normalize --> Dedupe["Dedupe Stage Keys"]
  Dedupe --> Rules["Rule-Based Suggestions"]
  Rules --> Review["Review Screen"]
  Review --> Confirm["User Confirms Add"]
  Confirm --> Create["Create Task/Rhythm Through Existing Path"]
```

### AI Edge Function Security

```mermaid
flowchart TD
  Client["Client AI Request"] --> Token["User Access Token"]
  Token --> Edge["Edge Function"]
  Edge --> Validate["Internal Validate User JWT"]
  Validate --> Plan["Server-Derived Plan"]
  Plan --> Limit["Daily Rate Limit"]
  Limit -->|Allowed| Claude["Anthropic"]
  Limit -->|Blocked| RateLimited["Structured rate_limited"]
  Claude --> Usage["Record Usage"]
  Usage --> Response["Structured Response"]
```

### Android Widget Done

```mermaid
flowchart TD
  Widget["Widget Done Tap"] --> Receiver["Android Receiver"]
  Receiver --> Transient["Write Temporary Done State"]
  Receiver --> Headless["Start Headless JS"]
  Headless --> Resolve["Resolve User and Task"]
  Resolve --> Complete["completeTask()"]
  Complete --> Snapshot["Refresh/Clear Snapshot"]
  Snapshot --> Redraw["Widget Redraw"]
```

---

## 34. Founder Learning Roadmap

If you want to become dangerous in this codebase, learn in this order.

### Stage 1: JavaScript and React Basics

Learn:

- Variables, objects, arrays.
- Functions.
- `async` / `await`.
- React components.
- `useState`, `useEffect`, `useMemo`, `useCallback`.

Practice:

- Build a small list screen.
- Add loading/empty/error states.
- Add request id guard to prevent stale async overwrite.

### Stage 2: Expo Router and Navigation

Learn:

- File routes.
- Route params.
- `router.push`, `router.replace`.
- Deep links.

Practice:

- Open `/quick-capture?text=hello`.
- Add a safe route param and read it.

### Stage 3: Local-First Storage

Learn:

- AsyncStorage.
- Local ids vs remote ids.
- Pending sync operations.

Practice:

- Trace `createTask` from button tap to local store.
- Trace `completeTask` from Home to reminder cleanup.

### Stage 4: Sync and Conflict Thinking

Learn:

- Idempotence.
- Soft deletes.
- Timestamp comparison.
- Merge rules.

Practice:

- Offline create/edit/complete, then reconnect.
- Read sync queue before/after.

### Stage 5: Native Boundaries

Learn:

- Expo config plugins.
- Why Android widget cannot read RN AsyncStorage directly.
- SharedPreferences.
- Headless JS.
- Why iOS widgets require separate architecture.

Practice:

- Introspect Expo config.
- Rebuild Android dev client after plugin change.

### Stage 6: Server-Side Security

Learn:

- Supabase Edge Functions.
- User JWT validation.
- Service role key server-only.
- Rate limits.
- Webhooks.

Practice:

- Trace AI request from `utils/aiClient.js` to Edge Function.
- Trace RevenueCat webhook to `user_entitlements`.

### Stage 7: Product Judgment

Learn:

- Why Home is selective.
- Why All Tasks is trustworthy.
- Why DROME avoids shame/guilt copy.
- Why calendar import is review-first.

Practice:

- Before changing code, write the user trust invariant you must preserve.

---

## 35. Known Risks / Follow-Up Work

These are not fixes in this documentation pass. They are the honest map of what needs verification or later work.

### Real-device certification still needed

- Offline/sync airplane-mode testing has code support and docs, but must be certified on real Android/iPhone devices.
- Android widget v5 needs repeated testing after fresh dev/prod builds.
- Android Share/File Intake is experimental and needs real-device share testing across Chrome, Files, PDFs/images, and dev-client reload behavior.
- iOS build/TestFlight behavior is not certified.

### RevenueCat still needs production dashboard validation

- Webhook code and migration exist by code review.
- Must configure RevenueCat dashboard webhook secret and product/entitlement ids.
- Must run TEST event and sandbox purchase/expiration/refund paths.

### Supabase deployment must be deliberate

- Migrations must be applied manually/through deployment pipeline.
- AI functions with internal auth need `--no-verify-jwt`.
- Secrets must be set server-side.

### Native build changes require rebuild

- Android widget plugin.
- Android share plugin.
- Calendar/location/notification/audio/Sentry native config.
- Do not expect Expo Go to prove native plugin behavior.

### External capture is promising but still delicate

- Pending intake TTL/handledAt behavior should be tested under repeated share, reload, and auth redirects.
- ACTION_SEND_MULTIPLE is not implemented.
- File extraction should remain conservative.

### AI attachment/voice paths need parity review

- Brain Dump, breakdown, and rhythm AI have had auth/entitlement hardening.
- Attachment/voice Edge Functions should be rechecked before production if they are exposed to users.

### Logging review before beta

- Ensure no noisy DEV logs remain in normal production builds.
- Check native Android logs for private content.
- Keep AI auth logs useful but not noisy after stability is confirmed.

### Store submission risks

- Android permissions should be reviewed in final introspected config.
- Calendar/location/audio/notification permission text must match real behavior.
- iOS privacy manifests/App Store privacy answers must be prepared.

### Product/UI polish still pending

- First-use coach marks need proper premium UI polish.
- Some foundation features are intentionally minimal.
- Profile/dev tools should remain clean in production.

### Future AI agents must preserve boundaries

- Do not "fix" Home by showing all tasks.
- Do not "fix" Calendar Import by auto-creating everything.
- Do not "fix" sync by making every write cloud-blocking.
- Do not "fix" premium by trusting client flags.
- Do not "fix" widget Done by completing directly in Java.

The safest next steps are:

1. Real-device offline/sync certification.
2. RevenueCat sandbox/webhook certification.
3. Android widget build certification.
4. Android external capture certification.
5. iOS dev build certification.
6. Final privacy/logging sweep.
7. Beta release gate checklist.
