# DROME

Mobile-first productivity app built with Expo, React Native, and TypeScript.

## Philosophy

Low friction, calm UX, minimal surface area, AI-assisted workflows, and a structure that scales with a solo developer.

## Prerequisites

- Node.js 20+
- npm or yarn
- [Expo Go](https://expo.dev/go) or a [development build](https://docs.expo.dev/develop/development-builds/introduction/)

## Setup

1. Install dependencies:

   ```bash
   npm install
   ```

   Prefer aligning native module versions with the SDK:

   ```bash
   npx expo install
   ```

2. Copy environment template:

   ```bash
   cp .env.example .env
   ```

3. Add app icons under `assets/images/` (see `app.json` paths) if not already present.

4. Start the dev server:

   ```bash
   npx expo start
   ```

## Project structure

| Path | Purpose |
|------|---------|
| `app/` | Expo Router routes and layouts |
| `components/` | Reusable UI and providers |
| `utils/` | Pure helpers, env, i18n |
| `services/` | App services (Supabase, analytics, notifications) |
| `ai/` | On-device NLP and future AI helpers |
| `models/` | Shared types and schemas |
| `integrations/` | Third-party adapters |
| `scripts/` | Maintenance scripts |
| `supabase/functions/` | Edge functions |
| `assets/` | Images, fonts, static files |

Path alias: `@/*` → project root (see `tsconfig.json`).

## Scripts

| Command | Description |
|---------|-------------|
| `npm start` | Start Expo dev server |
| `npm run ios` | Open iOS simulator |
| `npm run android` | Open Android emulator |
| `npm run lint` | Run ESLint |
| `npm run typecheck` | Run TypeScript |

## Native builds

Sentry is configured via the `@sentry/react-native/expo` plugin in `app.json`. Update `organization` and `project` to match your Sentry project before running `eas build`.

Background fetch and push notifications require a development build (not Expo Go).

## Supabase

1. Copy `.env.example` to `.env` and set `EXPO_PUBLIC_SUPABASE_ANON_KEY`.
2. Run `supabase/schema.sql` in the [Supabase SQL Editor](https://supabase.com/dashboard/project/_/sql) for your project.
3. Import the client anywhere:

   ```ts
   import { supabase } from '@/utils/supabase';
   ```

`breakdown_cache` is a shared read-only table from the client (writes use the service role via Edge Functions).

Run `supabase/migrations/002_auth_account_deletion.sql` after the main schema for account deletion and OAuth-related policies.

### Auth

- `utils/auth.js` — sign up/in, OAuth (Apple, Google), sign out, account deletion
- `utils/AuthContext.js` — session state, profile, redirects to `/(onboarding)` when signed out

Configure OAuth redirect URL in Supabase Dashboard → Authentication → URL Configuration:

- `drome://`

Enable Apple and Google providers in Authentication → Providers.

## Bundle identifiers

- iOS: `com.dvdbuilds.drome`
- Android: `com.dvdbuilds.drome`
- Deep link scheme: `drome://`
