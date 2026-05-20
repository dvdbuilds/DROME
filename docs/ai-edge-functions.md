# DROME AI Edge Functions

Claude/Anthropic calls must happen only inside Supabase Edge Functions.

Deploy Brain Dump AI extraction:

```sh
supabase functions deploy ai-brain-dump
```

Deploy AI task breakdowns:

```sh
supabase functions deploy get-breakdown
```

Breakdown cache v2 migration:

```sh
supabase db push
```

Or apply manually:

```sh
supabase/breakdown-cache-v2.sql
```

The current breakdown prompt version is `execution_v2`. Cache rows without
that `prompt_version` are intentionally ignored so stale tutorial-style
breakdowns are not reused.

Required Supabase secret:

```sh
supabase secrets set ANTHROPIC_API_KEY=...
```

Optional Supabase secrets for model selection:

```sh
supabase secrets set ANTHROPIC_FAST_MODEL=claude-3-5-haiku-latest
supabase secrets set ANTHROPIC_SMART_MODEL=claude-3-7-sonnet-latest
```

Do not add `ANTHROPIC_API_KEY` to Expo `.env` files or mobile code.
