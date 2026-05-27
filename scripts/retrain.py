import json
from pathlib import Path

import pandas as pd


INPUT_PATH = Path("data/corrections_clean.csv")
MODEL_PATH = Path("models/drome_classifier_new.joblib")
SKIP_PATH = Path("models/SKIP_UPLOAD")
METADATA_PATH = Path("models/training_metadata.json")
MIN_ROWS = 50
MIN_CATEGORIES = 2


def reset_outputs():
    MODEL_PATH.parent.mkdir(parents=True, exist_ok=True)
    for path in [MODEL_PATH, SKIP_PATH, METADATA_PATH]:
        if path.exists():
            path.unlink()


def write_skip(reason, rows=0, categories=0):
    SKIP_PATH.write_text(reason, encoding="utf-8")
    METADATA_PATH.write_text(
        json.dumps(
            {
                "status": "skipped",
                "reason": reason,
                "rows": rows,
                "categories": categories,
            },
            indent=2,
        ),
        encoding="utf-8",
    )
    print(reason)


def main():
    reset_outputs()

    if not INPUT_PATH.exists():
        write_skip("Not enough correction data to retrain.")
        return

    df = pd.read_csv(INPUT_PATH)
    if df.empty:
        write_skip("Not enough correction data to retrain.")
        return

    df["task_title_normalized"] = df["task_title_normalized"].fillna("").astype(str).str.strip()
    df["correct_category"] = df["correct_category"].fillna("").astype(str).str.strip().str.lower()
    df = df[(df["task_title_normalized"] != "") & (df["correct_category"] != "")]

    category_count = df["correct_category"].nunique()
    if len(df) < MIN_ROWS or category_count < MIN_CATEGORIES:
        write_skip("Not enough correction data to retrain.", rows=len(df), categories=category_count)
        return

    import joblib
    from sklearn.feature_extraction.text import TfidfVectorizer
    from sklearn.linear_model import LogisticRegression
    from sklearn.pipeline import Pipeline

    model = Pipeline(
        steps=[
            ("tfidf", TfidfVectorizer(ngram_range=(1, 2), min_df=1, max_features=5000)),
            ("classifier", LogisticRegression(max_iter=1000, class_weight="balanced")),
        ]
    )
    model.fit(df["task_title_normalized"], df["correct_category"])

    artifact = {
        "model": model,
        "training_rows": len(df),
        "categories": sorted(df["correct_category"].unique().tolist()),
        "correction_ids": df["id"].dropna().astype(str).tolist(),
        "notes": "TODO: Upgrade to DistilBERT/TFLite when enough correction data exists.",
    }
    joblib.dump(artifact, MODEL_PATH)
    METADATA_PATH.write_text(
        json.dumps(
            {
                "status": "trained",
                "rows": len(df),
                "categories": artifact["categories"],
                "artifact": str(MODEL_PATH),
            },
            indent=2,
        ),
        encoding="utf-8",
    )
    print(f"Trained classifier with {len(df)} rows across {category_count} categories.")


if __name__ == "__main__":
    main()
