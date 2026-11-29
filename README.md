# DROME

DROME is a productivity app for people who procrastinate. It isn't a to-do list. It shows you **one task at a time**, the next thing you should actually do, and helps you start it.

You dump everything on your mind (typed or spoken), DROME turns it into tasks, and the home screen only ever shows the next one.

**Status:** paused (June 2026). The core loop works on Android. It needs UI polish and a final security pass before a public launch. Landing page: [dromeapp.com](https://dromeapp.com)

## What it does

- **Brain Dump:** type or say everything on your mind and AI splits it into separate, actionable tasks. Things that aren't really tasks get filtered out.
- **One task at a time:** the home screen shows only the next action, not a list.
- **Task breakdowns:** if a task feels too big, DROME breaks it into smaller first steps. You can tap "try another way" for a different breakdown.
- **Rhythms:** recurring habits measured by consistency rate instead of streaks, so missing one day doesn't reset you to zero.
- **Momentum and re-entry:** helps you get back on track after a day off without guilt.
- **Flow State:** a focus mode with focus sounds.
- **CIRCLE:** public or private accountability rooms where people commit to tasks together.
- **Android widget and quick capture:** see and complete your next task from the home screen, or share text into DROME from other apps.
- **Works offline:** everything saves locally first and syncs to Supabase when you're back online.

## How the AI works

- All Claude calls happen inside **Supabase Edge Functions**, never in the app. The API keys stay on the server and can't be pulled out of the app bundle.
- Separate functions handle Brain Dump extraction, task breakdowns, rhythm parsing, image/attachment analysis and voice transcription (Whisper).
- AI usage is **rate limited per user** in the database, so one person can't run up the API bill.
- With no connection, Brain Dump falls back to **on-device parsing** with compromise.js.
- When a user corrects a task's predicted category, the correction is saved. A weekly GitHub Actions job retrains a small classifier (TF-IDF + logistic regression) from those corrections and only uploads it if it passes validation.

## Stack

| Part | Tech |
| --- | --- |
| App | React Native, Expo (Expo Router), TypeScript / JavaScript |
| Backend | Supabase: PostgreSQL, auth (email, Apple, Google), row-level security, Edge Functions |
| AI | Claude API, OpenAI Whisper, compromise.js on-device |
| Payments | RevenueCat |
| Monitoring | Sentry, PostHog |
| ML pipeline | Python, scikit-learn, GitHub Actions |

## How I built it

I wrote the product spec myself: what DROME is, every feature and the rules for how it should behave. I wrote it with Claude, and it's in `docs/DROME_TECHNICAL_BIBLE.md`. Most of the backend was built with OpenAI Codex working from that spec. I then moved to Claude Code to review it, tighten security and redo the UI.

## Project structure

| Path | What's in it |
| --- | --- |
| `app/` | Screens and navigation (Expo Router) |
| `components/` | Reusable UI |
| `services/` | Supabase, sync, notifications, analytics |
| `ai/` | On-device parsing, breakdowns, task selection |
| `utils/` | Helpers, auth, i18n |
| `plugins/` | Custom Expo config plugins for the Android widget and share capture |
| `supabase/` | Database schema, RLS policies, migrations and Edge Functions |
| `scripts/` | The retraining pipeline (Python) |
| `docs/` | The technical bible, release checklist, offline sync tests and setup guides |

## Running it

You'll need Node 20+ and a Supabase project.

1. `npm install`
2. `cp .env.example .env` and fill in your Supabase URL and anon key
3. Run `supabase/schema.sql` in the Supabase SQL editor, then the files in `supabase/migrations/`
4. Deploy the Edge Functions and set their secrets (see `docs/ai-edge-functions.md`)
5. `npx expo start`

Notifications, background sync and the widget need a development build, not Expo Go. Full release steps are in `docs/production-beta-readiness.md`.

| Command | What it does |
| --- | --- |
| `npm start` | Start the Expo dev server |
| `npm run android` | Run on Android |
| `npm run lint` | ESLint |
| `npm run typecheck` | TypeScript check |

## What's left

- UI polish across the main screens
- A final security review before launch
- iOS build and App Store assets
- Making the retrained classifier actually used by the app
