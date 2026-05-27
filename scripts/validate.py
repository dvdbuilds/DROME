import json
from collections import defaultdict
from pathlib import Path


MODEL_PATH = Path("models/drome_classifier_new.joblib")
SKIP_PATH = Path("models/SKIP_UPLOAD")
REPORT_PATH = Path("models/validation_report.json")
MIN_ACCURACY = 0.75

TEST_CASES = [
    ("write essay outline", "writing"),
    ("draft the weekly report", "writing"),
    ("finish blog post", "writing"),
    ("call mom", "communication"),
    ("email john about the invoice", "communication"),
    ("reply to the client", "communication"),
    ("buy groceries", "errand"),
    ("pick up medicine", "errand"),
    ("drop off package", "errand"),
    ("study thermodynamics", "study"),
    ("read chapter three", "study"),
    ("review lecture notes", "study"),
    ("go to gym", "exercise"),
    ("run for twenty minutes", "exercise"),
    ("train legs", "exercise"),
    ("clean my room", "routine"),
    ("prepare dinner", "routine"),
    ("wash dishes", "routine"),
    ("plan tomorrow", "focus"),
    ("organize priorities", "focus"),
    ("start project", "focus"),
]


def write_report(report):
    REPORT_PATH.parent.mkdir(parents=True, exist_ok=True)
    REPORT_PATH.write_text(json.dumps(report, indent=2), encoding="utf-8")


def main():
    if not MODEL_PATH.exists():
        SKIP_PATH.parent.mkdir(parents=True, exist_ok=True)
        SKIP_PATH.write_text("No model produced; skipping upload.", encoding="utf-8")
        write_report({"status": "skipped", "reason": "No model produced; skipping upload."})
        print("No model produced; skipping upload.")
        return

    import joblib

    artifact = joblib.load(MODEL_PATH)
    model = artifact["model"]
    classes = set(getattr(model.named_steps["classifier"], "classes_", []))
    usable_cases = [(text, label) for text, label in TEST_CASES if label in classes]
    if len(usable_cases) < 5:
        raise RuntimeError("Not enough hardcoded validation examples match trained categories.")

    predictions = model.predict([text for text, _ in usable_cases])
    correct = 0
    category_totals = defaultdict(int)
    category_correct = defaultdict(int)

    for (_, label), prediction in zip(usable_cases, predictions):
        category_totals[label] += 1
        if prediction == label:
            correct += 1
            category_correct[label] += 1

    accuracy = correct / len(usable_cases)
    per_category = {
        category: category_correct[category] / total
        for category, total in sorted(category_totals.items())
    }
    report = {
        "status": "passed" if accuracy >= MIN_ACCURACY else "failed",
        "accuracy": accuracy,
        "per_category_accuracy": per_category,
        "validated_cases": len(usable_cases),
        "trained_categories": sorted(classes),
    }
    write_report(report)

    print(f"Validation accuracy: {accuracy:.2f}")
    for category, value in per_category.items():
        print(f"{category}: {value:.2f}")

    if accuracy < MIN_ACCURACY:
        raise RuntimeError(f"Validation accuracy {accuracy:.2f} is below threshold {MIN_ACCURACY:.2f}.")


if __name__ == "__main__":
    main()
