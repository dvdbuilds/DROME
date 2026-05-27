from pathlib import Path

import pandas as pd


INPUT_PATH = Path("data/corrections_raw.csv")
OUTPUT_PATH = Path("data/corrections_clean.csv")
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


def empty_frame():
    return pd.DataFrame(columns=COLUMNS)


def write_empty_csv():
    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    empty_frame().to_csv(OUTPUT_PATH, index=False)


def main():
    if not INPUT_PATH.exists():
        write_empty_csv()
        print("No raw corrections file found; wrote empty clean dataset.")
        return

    df = pd.read_csv(INPUT_PATH)
    if df.empty:
        write_empty_csv()
        print("No raw corrections to clean.")
        return

    for column in COLUMNS:
        if column not in df.columns:
            df[column] = None

    clean = df[COLUMNS].copy()
    clean["task_title_normalized"] = (
        clean["task_title_normalized"]
        .fillna("")
        .astype(str)
        .str.lower()
        .str.replace(r"\s+", " ", regex=True)
        .str.strip()
    )
    clean["correct_category"] = clean["correct_category"].fillna("").astype(str).str.lower().str.strip()
    clean["agreement_count"] = pd.to_numeric(clean["agreement_count"], errors="coerce").fillna(0).astype(int)

    clean = clean[clean["agreement_count"] >= 3]
    clean = clean[clean["task_title_normalized"] != ""]
    clean = clean[clean["correct_category"] != ""]
    clean = clean.drop_duplicates(subset=["task_title_normalized"], keep="last")

    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    clean.to_csv(OUTPUT_PATH, index=False)
    print(f"Wrote {len(clean)} clean correction rows.")


if __name__ == "__main__":
    main()
