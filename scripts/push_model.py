import hashlib
import json
import os
from datetime import datetime, timezone
from pathlib import Path


MODEL_PATH = Path("models/drome_classifier_new.joblib")
SKIP_PATH = Path("models/SKIP_UPLOAD")
REPORT_PATH = Path("models/validation_report.json")


def require_env(name):
    value = os.environ.get(name)
    if not value:
        raise RuntimeError(f"Missing required environment variable: {name}")
    return value


def md5_for_file(path):
    digest = hashlib.md5()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def load_accuracy():
    if not REPORT_PATH.exists():
        return None
    report = json.loads(REPORT_PATH.read_text(encoding="utf-8"))
    return report.get("accuracy")


def mark_corrections_synced(client, correction_ids):
    if not correction_ids:
        print("No correction ids to mark synced.")
        return

    now = datetime.now(timezone.utc).isoformat()
    for start in range(0, len(correction_ids), 100):
        batch = correction_ids[start:start + 100]
        (
            client.table("classification_corrections")
            .update({"synced": True, "updated_at": now})
            .in_("id", batch)
            .execute()
        )
    print(f"Marked {len(correction_ids)} corrections synced.")


def try_insert_model_version(client, version, model_url, checksum, accuracy):
    try:
        (
            client.table("model_versions")
            .insert(
                {
                    "version": version,
                    "accuracy": accuracy,
                    "model_url": model_url,
                    "checksum": checksum,
                }
            )
            .execute()
        )
        print("Inserted model_versions row.")
    except Exception as error:
        message = str(error)
        if "model_versions" in message or "relation" in message or "42P01" in message:
            print("model_versions table not available; continuing after upload.")
            return
        raise


def main():
    if SKIP_PATH.exists():
        print("SKIP_UPLOAD present; no model upload needed.")
        return

    if not MODEL_PATH.exists():
        raise RuntimeError("Model artifact missing and SKIP_UPLOAD marker was not found.")

    supabase_url = require_env("SUPABASE_URL")
    supabase_service_key = require_env("SUPABASE_SERVICE_KEY")
    bucket_name = require_env("MODEL_BUCKET_NAME")

    import joblib
    from supabase import create_client

    client = create_client(supabase_url, supabase_service_key)

    version = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
    storage_path = f"classifiers/drome_classifier_{version}.joblib"
    checksum = md5_for_file(MODEL_PATH)

    with MODEL_PATH.open("rb") as model_file:
        client.storage.from_(bucket_name).upload(
            path=storage_path,
            file=model_file.read(),
            file_options={
                "content-type": "application/octet-stream",
                "upsert": "false",
            },
        )

    model_url = client.storage.from_(bucket_name).get_public_url(storage_path)
    accuracy = load_accuracy()
    print(f"Uploaded model artifact to {storage_path}.")

    try_insert_model_version(client, version, model_url, checksum, accuracy)

    artifact = joblib.load(MODEL_PATH)
    mark_corrections_synced(client, artifact.get("correction_ids", []))


if __name__ == "__main__":
    main()
