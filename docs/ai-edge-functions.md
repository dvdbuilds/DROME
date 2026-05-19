# DROME AI Edge Functions

Claude/Anthropic calls must happen only inside Supabase Edge Functions.

Deploy Brain Dump AI extraction:

```sh
supabase functions deploy ai-brain-dump
```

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
