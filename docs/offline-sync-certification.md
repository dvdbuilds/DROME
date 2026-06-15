# DROME Offline Sync Certification

Last updated: 2026-06-15

This checklist certifies DROME's local-first behavior on a real device. The goal is to prove that user actions remain safe through airplane mode, app restarts, reconnect, and cloud restore.

DROME should never make the user feel responsible for syncing. Changes save locally first and sync automatically when the device comes back online.

## Scope

Use this pass to test:
- Manual task creation, edit, completion, defer, and archive/delete.
- Rhythm creation and completion.
- App close/reopen while offline.
- Reconnect and queue drain.
- Supabase row state after sync.
- Home next action after restore.
- Reminder duplication after sync.

Do not test yet:
- RevenueCat webhook production entitlement changes.
- Android Share Sheet file intake reliability.
- Native widget silent Done as the primary sync certification path.
- Calendar import edge cases beyond confirming calendar-created items behave like normal tasks if already available.
- Multi-device conflict racing unless the single-device pass is green.

## Debug Helpers

In development builds, `utils/syncStatus.js` exports `getDevSyncDebugSnapshot(userId, { log: true })`.

It reports counts only:
- `pendingSyncOperationCount`
- `failedSyncOperationCount`
- `taskPendingCount`
- `taskFailedCount`
- `rhythmPendingCount`
- `rhythmFailedCount`
- `lastSyncAttemptAt`
- `lastSyncAt`
- `lastError`
- `isSyncing`

It does not log task titles, Brain Dump text, private content, or payload bodies.

Expected useful logs:
- `[sync] restore summary`
- `[sync] requeue summary`
- `[sync-status] force sync failed`
- `[sync-cert] debug snapshot`

Failure logs to investigate:
- `failedSyncOperationCount > 0` after reconnect and retry.
- `taskFailedCount > 0` or `rhythmFailedCount > 0` after reconnect.
- Repeated `sync_failed` while the device is online.
- Queue counts increasing after repeated app opens without new user actions.

## Test Setup

1. Use a physical iPhone or Android device.
2. Install the current dev build.
3. Sign in with a test user.
4. Confirm the device has network access.
5. Open Home once so local storage, profile, reminders, and queue state initialize.
6. In Supabase, identify the test user's `auth.users.id`.
7. If possible, start with a clean test user or record the current task/rhythm row counts.

Optional before baseline:
1. Open Profile developer tools.
2. Trigger Force sync now.
3. Confirm the passive sync status settles.
4. In dev console, call `getDevSyncDebugSnapshot(userId, { log: true })` if available in your debug harness.

Expected baseline:
- Pending sync operations are 0.
- Failed sync operations are 0.
- Home shows one sensible next action or an empty state.

## Certification Steps

### 1. Airplane Mode Create Task

1. Turn on airplane mode.
2. Create a manual task named for the test, for example `Offline QA task`.
3. Return to Home.

Expected:
- Task appears immediately.
- App does not hang or show raw network errors.
- Dev snapshot shows at least one pending task or sync operation.
- Supabase does not need to update yet.

Failure:
- Task disappears before reconnect.
- App blocks creation on network.
- Queue remains 0 even though the task is not in Supabase.

### 2. Offline Edit Twice

1. While still offline, edit the task title or metadata.
2. Edit it again.
3. Reopen the task if the UI supports it.

Expected:
- Latest local edit is visible.
- Sync queue should merge or preserve the latest update.
- No duplicate local task appears.

Failure:
- First edit overwrites the second edit after navigation.
- Multiple copies of the same task appear.
- Queue grows with obvious duplicate create operations for the same local item.

### 3. Offline Complete

1. Complete the offline task.
2. Return to Home.

Expected:
- Task leaves active Home execution.
- Completion state is preserved locally.
- Queue shows pending work.
- No guilt or failure copy appears.

Failure:
- Completed task remains the current Home action.
- Completing throws a network error to the user.
- Completion is lost after navigation.

### 4. Offline Delete or Archive

1. Create a second offline task.
2. Delete/archive/remove it using the current app behavior.
3. Reopen the relevant screen.

Expected:
- Removed item does not appear in active queues.
- Local record may remain as a tombstone until sync.
- Queue has pending delete/archive operation.

Failure:
- Removed item reappears immediately.
- Active Home points to the removed item.
- Delete/archive requires network.

### 5. Offline Rhythm Create and Complete

1. Create a rhythm while offline if the app allows it.
2. If it is due, complete it from Rhythms or Home.
3. Reopen Home.

Expected:
- Rhythm appears locally.
- Completion updates progress once.
- Due rhythm does not duplicate repeatedly.
- Queue shows pending rhythm operation.

Failure:
- Rhythm creation requires network.
- Completing once creates duplicate progress.
- Reopening app creates duplicate rhythm instances.

### 6. Reopen App Offline

1. Force close the app while still in airplane mode.
2. Reopen it.
3. Visit Home, Tasks, and Rhythms.

Expected:
- App starts without hanging on Supabase.
- Offline-created and offline-updated state is still present.
- Completed/deleted items do not return to active Home.
- No duplicate local records appear.

Failure:
- Startup blocks indefinitely.
- Local changes vanish.
- Home selects completed/deleted items.

### 7. Reconnect

1. Turn airplane mode off.
2. Wait for network to return.
3. Keep the app open for 60-120 seconds.
4. If needed in dev tools, tap Force sync now.

Expected:
- Sync runs automatically on reconnect.
- Queue drains to 0 or a known non-blocking queue remains.
- `lastSyncAt` updates.
- `lastError` clears.
- Supabase rows reflect final local state.

Failure:
- Queue remains stuck with failed operations while online.
- `lastError` stays `sync_failed` after retries.
- Supabase receives duplicate rows for one local task/rhythm.

### 8. Verify Supabase Rows

In Supabase, check the test user's rows:

Tasks:
- Offline-created active task exists once if not completed/deleted.
- Completed task has completed status and completed timestamp.
- Deleted/archived task is not active.
- `source` is preserved, for example `manual_input`, `brain_dump`, `calendar_import`, or `quick_capture`.

Rhythms:
- Offline-created rhythm exists once.
- Completion/progress fields changed once.
- `source` is preserved where applicable.

Failure:
- Duplicate rows with the same user-facing item.
- Completed task is active remotely.
- Deleted/archived item is restored as active.
- Source changes to a generic value unexpectedly.

### 9. Verify No Duplicate Local Records

1. Reopen the app after reconnect.
2. Visit Home, Tasks, and Rhythms.
3. Re-run the dev snapshot if available.

Expected:
- No duplicate cards.
- Home next action is sensible.
- Queue is drained or only contains expected retryable non-task work.
- Failed counts are 0.

Failure:
- Same task/rhythm appears twice.
- Home points to an item that is completed/deleted.
- Queue count increases on every app open without new actions.

### 10. Reminder Cleanup

1. Create a task with due time.
2. Let it schedule a reminder.
3. Complete or delete it offline.
4. Reconnect and reopen.

Expected:
- Stale reminders are cancelled or prevented.
- Reconnect does not schedule duplicate reminders.
- Newly restored active tasks have stable reminder identifiers.

Failure:
- Completed/deleted task still fires reminders.
- Reopening app schedules multiple reminders for the same task.
- Reminder copy lacks the item title.

## Recovery From A Bad Test

Use a disposable test user whenever possible.

If the local state is bad:
1. Capture dev snapshot counts.
2. Export console logs around sync errors.
3. Force sync once while online.
4. If still bad, sign out and sign back in with the same test user.
5. If duplicates exist in Supabase, record the duplicate row ids and timestamps before cleanup.

If Supabase state is bad:
1. Do not delete production user data.
2. For test users only, archive duplicate task/rhythm rows instead of hard deleting where possible.
3. Keep one canonical row with the latest intended state.
4. Reopen the app and confirm restore does not recreate duplicates.

## Certification Pass Criteria

The pass is green when:
- Offline actions appear immediately.
- App reopen offline preserves local changes.
- Reconnect syncs final local intent.
- Supabase has no duplicate task/rhythm rows.
- Completed/deleted items do not reappear as active.
- Sync queue drains.
- Home next action is not stale.
- Reminders do not duplicate.
- No private content appears in logs.

The pass is not green when:
- User actions vanish.
- Remote stale state overwrites local user actions.
- Duplicate records appear.
- Completed/deleted items become active again.
- Queue stays failed after reconnect.
- Home or widget points to stale completed/deleted work.
- Logs expose task titles, Brain Dump text, private notes, or payload bodies.
