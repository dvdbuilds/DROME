import os
from pathlib import Path

import pandas as pd


OUTPUT_PATH = Path("data/corrections_raw.csv")
COLUMNS = [
    "id",
    "original_text",
    "task_title_normalized",
    "correct_category",
    "correct_preferred_time",
    "correction_type",
    "agreement_count",
    "created_at",
]


def require_env(name):
    value = os.environ.get(name)
    if not value:
        raise RuntimeError(f"Missing required environment variable: {name}")
    return value


def write_empty_csv():
    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    pd.DataFrame(columns=COLUMNS).to_csv(OUTPUT_PATH, index=False)


def main():
    supabase_url = require_env("SUPABASE_URL")
    supabase_service_key = require_env("SUPABASE_SERVICE_KEY")

    from supabase import create_client

    client = create_client(supabase_url, supabase_service_key)

    response = (
        client.table("classification_corrections")
        .select(",".join(COLUMNS))
        .gte("agreement_count", 3)
        .eq("synced", False)
        .execute()
    )
    rows = response.data or []

    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    if not rows:
        write_empty_csv()
        print("Pulled 0 usable correction rows.")
        return

    pd.DataFrame(rows, columns=COLUMNS).to_csv(OUTPUT_PATH, index=False)
    print(f"Pulled {len(rows)} correction rows.")


if __name__ == "__main__":
    main()
