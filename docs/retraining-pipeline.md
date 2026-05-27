# DROME Retraining Pipeline

DROME collects implicit classification corrections when a user changes a predicted task category or preferred time before saving. This pipeline is the foundation for turning those corrections into a lightweight classifier update.

## What It Does

The weekly GitHub Actions workflow:

1. Pulls unsynced corrections from `public.classification_corrections`.
2. Keeps only rows where `agreement_count >= 3` and `synced = false`.
3. Cleans the data and removes duplicate normalized task titles.
4. Trains a small `TfidfVectorizer + LogisticRegression` category classifier when enough data exists.
5. Validates the model against a fixed smoke-test set.
6. Uploads the model artifact to Supabase Storage only if validation passes.
7. Marks the used correction rows as `synced = true` after upload succeeds.

The app runtime does not depend on this pipeline yet.

## Required GitHub Secrets

Set these repository secrets before enabling uploads:

- `SUPABASE_URL`
- `SUPABASE_SERVICE_KEY`
- `MODEL_BUCKET_NAME`

The service key is used only in GitHub Actions. Do not commit it to the repo.

## Empty Data Behavior

If there are no eligible corrections, the pipeline creates empty CSV files, writes a `models/SKIP_UPLOAD` marker, and exits successfully. This keeps the weekly job quiet while DROME is still collecting enough correction data.

Retraining currently requires:

- at least 50 clean rows
- at least 2 corrected categories

## Current Limitations

- The v1 classifier trains only task category labels.
- Preferred-time corrections are stored for future use but are not trained yet.
- The validation set is a simple hardcoded smoke test, not a full offline evaluation suite.
- The model is not automatically downloaded or used by the app runtime yet.

## Future TODO

- Add a stronger validation set from held-out correction data.
- Train preferred-time prediction separately.
- Upgrade to DistilBERT/TFLite when enough correction data exists.
- Add model download/version selection in the app after the remote artifact format is stable.
