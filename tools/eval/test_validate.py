import json
import tempfile
import unittest
from pathlib import Path

import validate


def write_jsonl(rows):
    tmp = tempfile.NamedTemporaryFile(
        "w", suffix=".jsonl", delete=False, encoding="utf-8"
    )
    with tmp:
        for row in rows:
            tmp.write(json.dumps(row, ensure_ascii=False) + "\n")
    return Path(tmp.name)


def base_case(**overrides):
    case = {
        "id": "task-order-list",
        "datasetVersion": "2026-11-21.1",
        "source": "sim",
        "language": "zh",
        "intent": "order",
        "turns": [
            {
                "turn": 1,
                "user": "帮我查订单",
                "expect": {
                    "mustMention": [],
                    "mustNotMention": [],
                    "expectAction": "none",
                    "expectOutcome": "reply",
                },
            }
        ],
        "conversationExpect": {"finalOutcome": "reply", "maxLatencyMs": 10000},
    }
    case.update(overrides)
    return case


def conversation_envelope(**overrides):
    case = base_case()
    meta = {
        "datasetVersion": case["datasetVersion"],
        "source": case["source"],
        "language": case["language"],
        "intent": case["intent"],
        "turns": case["turns"],
        "conversationExpect": case["conversationExpect"],
    }
    row = {
        "externalKey": case["id"],
        "question": "帮我查订单",
        "answer": "",
        "expect": {},
        "expected": None,
        "expectedAnswer": None,
        "metadata": meta,
        "tags": [],
    }
    row.update(overrides)
    return row


class DatasetValidationTest(unittest.TestCase):
    def test_valid_case_rows_pass(self):
        self.assertEqual(validate.validate_case_rows([base_case()], "inline"), [])

    def test_cached_envelope_adapter_passes(self):
        adapted = validate.dataset_client.adapt_conversation_case(
            conversation_envelope()
        )
        self.assertEqual(validate.validate_case_rows([adapted], "dataset"), [])

    def test_duplicate_id_rejected(self):
        errors = validate.validate_case_rows([base_case(), base_case()], "inline")
        self.assertTrue(any("duplicate case id" in e for e in errors), errors)

    def test_invalid_enum_rejected(self):
        errors = validate.validate_case_rows(
            [base_case(source="bogus")], "inline"
        )
        self.assertTrue(any("not in" in e for e in errors), errors)

    def test_turn_sequence_rejected(self):
        case = base_case()
        case["turns"][0]["turn"] = 2
        errors = validate.validate_case_rows([case], "inline")
        self.assertTrue(any("expected 1" in e for e in errors), errors)

    def test_mixed_dataset_versions_rejected(self):
        errors = validate.validate_case_rows(
            [base_case(), base_case(id="task-order-shipping", datasetVersion="2026-11-22.1")],
            "inline",
        )
        self.assertTrue(any("mixed datasetVersion" in e for e in errors), errors)

    def test_deterministic(self):
        rows = [base_case()]
        first = validate.validate_case_rows(rows, "inline")
        second = validate.validate_case_rows(rows, "inline")
        self.assertEqual(first, second)


class SelectionValidationTest(unittest.TestCase):
    def selection(self, **overrides):
        data = {
            "id": "conv-1",
            "datasetVersion": "2026-11-21.1",
            "conversationId": "cmwoxvd3b00a2mn3cz6h1eahg",
            "source": "sim",
            "language": "zh",
            "intent": "general",
        }
        data.update(overrides)
        return data

    def test_valid(self):
        path = write_jsonl([self.selection()])
        self.assertEqual(validate.validate_selection(path), [])

    def test_duplicate_conversation_rejected(self):
        path = write_jsonl(
            [self.selection(), self.selection(id="conv-2")]
        )
        errors = validate.validate_selection(path)
        self.assertTrue(any("duplicate conversationId" in e for e in errors), errors)


class FeedbackValidationTest(unittest.TestCase):
    def test_boolean_requires_zero_or_one(self):
        path = write_jsonl(
            [
                {
                    "caseId": "task-order-list",
                    "turn": 1,
                    "key": "language_match",
                    "scoreType": "boolean",
                    "score": 2,
                    "source": "CODE",
                    "evaluatorVersion": "1.0.0",
                }
            ]
        )
        errors = validate.validate_feedback(path)
        self.assertTrue(any("boolean score" in e for e in errors), errors)

    def test_categorical_requires_value(self):
        path = write_jsonl(
            [
                {
                    "caseId": "task-order-list",
                    "turn": 1,
                    "key": "correctness",
                    "scoreType": "categorical",
                    "source": "LLM",
                    "evaluatorVersion": "1.0.0",
                }
            ]
        )
        errors = validate.validate_feedback(path)
        self.assertTrue(any("requires value" in e for e in errors), errors)

    def test_boolean_unknown_allowed_without_score(self):
        path = write_jsonl(
            [
                {
                    "caseId": "task-order-list",
                    "turn": 1,
                    "key": "language_match",
                    "scoreType": "boolean",
                    "value": "unknown",
                    "source": "CODE",
                    "evaluatorVersion": "1.0.0",
                }
            ]
        )
        self.assertEqual(validate.validate_feedback(path), [])


class ManifestValidationTest(unittest.TestCase):
    def manifest(self, **overrides):
        data = {
            "runId": "run-1",
            "datasetVersion": "2026-11-21.1",
            "caseCount": 10,
            "repetitions": 1,
            "model": "deepseek-chat",
            "promptVersions": {"wallet": 2},
            "ragIndexVersion": "2026-11-20",
            "judgeVersion": None,
            "evaluatorVersions": {"language_match": "1.0.0"},
            "startedAt": "2026-11-21T10:00:00Z",
            "finishedAt": "2026-11-21T10:05:00Z",
        }
        data.update(overrides)
        return data

    def test_valid(self):
        tmp = tempfile.NamedTemporaryFile(
            "w", suffix=".json", delete=False, encoding="utf-8"
        )
        with tmp:
            json.dump(self.manifest(), tmp)
        self.assertEqual(validate.validate_manifest(Path(tmp.name)), [])

    def test_reversed_time_rejected(self):
        tmp = tempfile.NamedTemporaryFile(
            "w", suffix=".json", delete=False, encoding="utf-8"
        )
        with tmp:
            json.dump(
                self.manifest(finishedAt="2026-11-21T09:00:00Z"), tmp
            )
        errors = validate.validate_manifest(Path(tmp.name))
        self.assertTrue(any("earlier than startedAt" in e for e in errors), errors)


if __name__ == "__main__":
    unittest.main()
