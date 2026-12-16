import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import replay  # noqa: E402


def metrics(accuracy=0.9, macro_f1=0.88):
    return {
        "accuracy": accuracy,
        "macro_f1": macro_f1,
        "total": 10,
        "per_domain": {},
    }


class BaselineFormatTest(unittest.TestCase):
    def test_resolve_by_dataset_name(self):
        raw = {
            "baselines": {
                "intent-golden": {
                    "dataset": "intent-golden",
                    "datasetVersionId": "v1",
                    "contentHash": "hash-1",
                    "accuracy": 0.99,
                    "macro_f1": 0.98,
                }
            }
        }
        entry = replay.resolve_baseline(raw, "intent-golden")
        self.assertIsNotNone(entry)
        self.assertEqual(entry["contentHash"], "hash-1")

    def test_resolve_legacy_path_key_maps_to_dataset(self):
        raw = {"baselines": {"golden/intent.jsonl": {"accuracy": 0.99, "macro_f1": 0.98}}}
        entry = replay.resolve_baseline(raw, "intent-golden")
        self.assertIsNotNone(entry)
        self.assertEqual(entry["accuracy"], 0.99)

    def test_make_baseline_entry_records_dataset_and_provenance(self):
        result = {"run_at": "2026-12-16T10:00:00", "dataset": "intent-golden"}
        prov = {"versionId": "v2", "contentHash": "hash-2"}
        entry = replay.make_baseline_entry(result, metrics(), prov)
        self.assertEqual(entry["dataset"], "intent-golden")
        self.assertEqual(entry["datasetVersionId"], "v2")
        self.assertEqual(entry["contentHash"], "hash-2")
        self.assertNotIn("golden_file", entry)

    def test_write_baseline_migrates_legacy_keys(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "baseline.json"
            path.write_text(
                json.dumps(
                    {
                        "baselines": {
                            "golden/intent.jsonl": {"accuracy": 0.99, "macro_f1": 0.98},
                            "golden/intent.holdout.jsonl": {
                                "accuracy": 0.9,
                                "macro_f1": 0.9,
                            },
                        }
                    }
                ),
                encoding="utf-8",
            )
            entry = {
                "dataset": "intent-golden",
                "datasetVersionId": "v2",
                "contentHash": "hash-2",
                "accuracy": 0.95,
                "macro_f1": 0.94,
            }
            replay.write_baseline(path, "intent-golden", entry)
            raw = json.loads(path.read_text(encoding="utf-8"))
            keys = set(raw["baselines"])
            self.assertIn("intent-golden", keys)
            self.assertIn("intent-holdout", keys)
            self.assertNotIn("golden/intent.jsonl", keys)
            self.assertEqual(raw["baselines"]["intent-golden"]["contentHash"], "hash-2")


class BaselineCompareTest(unittest.TestCase):
    def test_compare_same_hash_reports_deltas(self):
        baseline = {
            "datasetVersionId": "v1",
            "contentHash": "hash-1",
            "accuracy": 0.8,
            "macro_f1": 0.78,
        }
        result = replay.compare_with_baseline(
            metrics(0.9, 0.88), baseline, {"versionId": "v1", "contentHash": "hash-1"}
        )
        self.assertTrue(result["has_baseline"])
        self.assertTrue(result["comparable"])
        self.assertAlmostEqual(result["delta_accuracy"], 0.1)
        self.assertAlmostEqual(result["delta_macro_f1"], 0.1)

    def test_compare_different_hash_marks_incomparable(self):
        baseline = {
            "datasetVersionId": "v1",
            "contentHash": "hash-1",
            "accuracy": 0.8,
            "macro_f1": 0.78,
        }
        result = replay.compare_with_baseline(
            metrics(0.9, 0.88), baseline, {"versionId": "v2", "contentHash": "hash-2"}
        )
        self.assertTrue(result["has_baseline"])
        self.assertFalse(result["comparable"])
        self.assertIn("hash-2", result["incompatible_reason"])
        self.assertIsNone(result["delta_accuracy"])
        self.assertEqual(result["baseline_accuracy"], 0.8)

    def test_compare_legacy_baseline_without_hash_is_comparable(self):
        baseline = {"accuracy": 0.8, "macro_f1": 0.78}
        result = replay.compare_with_baseline(
            metrics(0.9, 0.88), baseline, {"versionId": "v2", "contentHash": "hash-2"}
        )
        self.assertTrue(result["comparable"])
        self.assertAlmostEqual(result["delta_accuracy"], 0.1)


if __name__ == "__main__":
    unittest.main()
