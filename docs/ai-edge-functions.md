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

Deploy natural input rhythm parsing:

```sh
supabase functions deploy parse-rhythm
```

Deploy Attachment Dump analysis:

```sh
supabase functions deploy analyze-attachment-dump
```

Deploy Voice Dump transcription:

```sh
supabase functions deploy transcribe-voice-dump
```

Attachment Dump supports image analysis through Anthropic vision when the
function is deployed with `ANTHROPIC_API_KEY`. Plain text files are sent as
text. PDF analysis currently returns a friendly unavailable response until
server-side PDF text extraction is added.

Voice Dump transcription sends completed premium recordings to the
`transcribe-voice-dump` Edge Function, which calls OpenAI's transcription
endpoint from Supabase only. The mobile app must never include an OpenAI key.

Brain Dump and Rhythm NLP share the same parsing/routing architecture, but
their UX intent is different: Brain Dump can review mixed tasks and rhythms,
while Rhythm NLP is for recurring commitments and redirects one-time items
back into the task flow after confirmation.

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
supabase secrets set OPENAI_API_KEY=...
```

Optional Supabase secrets for model selection:

```sh
supabase secrets set ANTHROPIC_FAST_MODEL=claude-3-5-haiku-latest
supabase secrets set ANTHROPIC_SMART_MODEL=claude-3-7-sonnet-latest
supabase secrets set OPENAI_TRANSCRIBE_MODEL=gpt-4o-mini-transcribe
```

Do not add `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` to Expo `.env` files or
mobile code.
