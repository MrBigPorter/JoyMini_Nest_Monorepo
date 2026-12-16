import argparse
import unittest

import dataset_client as dc


def envelope(**overrides):
    row = {
        "externalKey": "case-1",
        "question": "问题",
        "answer": "",
        "expect": {},
        "expected": None,
        "expectedAnswer": None,
        "metadata": {},
        "tags": [],
    }
    row.update(overrides)
    return row


class RagAdapterTest(unittest.TestCase):
    def test_maps_golden_kb_envelope(self):
        item = dc.adapt_rag_case(
            envelope(
                externalKey="knowledge:r01",
                question="How do I contact support?",
                expected=["contact-support"],
                expectedAnswer="Use in-app chat.",
                metadata={
                    "domain": "common",
                    "lang": "en",
                    "sourceType": "typical",
                    "e2eCaseId": "knowledge:r01",
                    "note": "客服入口",
                },
            )
        )
        self.assertEqual(
            item,
            {
                "id": "r01",
                "query": "How do I contact support?",
                "expectedDocIds": ["contact-support"],
                "expectedAnswer": "Use in-app chat.",
                "domain": "common",
                "lang": "en",
                "sourceType": "typical",
                "note": "客服入口",
            },
        )

    def test_negative_case_allows_empty_expected_and_blank_answer(self):
        item = dc.adapt_rag_case(
            envelope(
                externalKey="knowledge:neg-1",
                question="写首诗",
                expected=[],
                expectedAnswer="   ",
                metadata={"domain": "common", "lang": "zh", "sourceType": "negative"},
            )
        )
        self.assertEqual(item["expectedDocIds"], [])
        self.assertNotIn("expectedAnswer", item)
        self.assertEqual(item["id"], "neg-1")

    def test_missing_id_rejected(self):
        with self.assertRaises(ValueError):
            dc.adapt_rag_case(envelope(externalKey=None))


class IntentAdapterTest(unittest.TestCase):
    def test_maps_intent_envelope(self):
        item = dc.adapt_intent_case(
            envelope(
                externalKey="o01",
                question="我的订单到哪了",
                expect={"intent": "order"},
                tags=["order"],
                metadata={"note": "典型订单查询"},
            )
        )
        self.assertEqual(
            item,
            {
                "id": "o01",
                "input": "我的订单到哪了",
                "expect": "order",
                "tags": ["order"],
                "note": "典型订单查询",
            },
        )

    def test_missing_expect_intent_rejected(self):
        with self.assertRaises(ValueError):
            dc.adapt_intent_case(envelope(expect={}))


class TaskAdapterTest(unittest.TestCase):
    def test_maps_task_envelope(self):
        expect_task = {
            "intent": "order",
            "mustMention": ["AIQ1"],
        }
        item = dc.adapt_task_case(
            envelope(
                externalKey="task-order-list",
                question="帮我查订单",
                expect={"intent": "order", "expectTask": expect_task},
                tags=["task", "read"],
                metadata={"note": "fixture", "fixtures": {"user": "u1"}},
            )
        )
        self.assertEqual(
            item,
            {
                "id": "task-order-list",
                "input": "帮我查订单",
                "expect": "order",
                "tags": ["task", "read"],
                "note": "fixture",
                "fixtures": {"user": "u1"},
                "expectTask": expect_task,
            },
        )


class ConversationAdapterTest(unittest.TestCase):
    def test_maps_conversation_envelope(self):
        meta = {
            "datasetVersion": "2026-11-21.1",
            "source": "sim",
            "language": "zh",
            "intent": "order",
            "channel": "app",
            "note": "",
            "fixtures": {"user": "u1"},
            "turns": [
                {
                    "turn": 1,
                    "user": "帮我查订单",
                    "expect": {
                        "mustMention": ["AIQ1"],
                        "mustNotMention": [],
                        "expectAction": "none",
                        "expectOutcome": "reply",
                    },
                }
            ],
            "conversationExpect": {"finalOutcome": "reply", "maxLatencyMs": 10000},
        }
        item = dc.adapt_conversation_case(
            envelope(
                externalKey="task-order-list",
                question="帮我查订单",
                tags=["task", "read"],
                metadata=meta,
            )
        )
        self.assertEqual(item["id"], "task-order-list")
        self.assertEqual(item["datasetVersion"], "2026-11-21.1")
        self.assertEqual(item["tags"], ["task", "read"])
        self.assertEqual(item["turns"], meta["turns"])
        self.assertEqual(item["conversationExpect"], meta["conversationExpect"])
        self.assertNotIn("metadata", item)


class CliOptionsTest(unittest.TestCase):
    def test_default_main_dataset_and_legacy_alias(self):
        parser = dc.make_dataset_parser("测试", "intent-golden", legacy_flags=("--golden",))
        args = parser.parse_args([])
        self.assertEqual(
            dc.resolve_dataset_args(args, "intent-golden"),
            ("intent-golden", None, False),
        )
        args = parser.parse_args(["--dataset", "other", "--version-id", "v1", "--offline"])
        self.assertEqual(
            dc.resolve_dataset_args(args, "intent-golden"),
            ("other", "v1", True),
        )
        args = parser.parse_args(["--golden", "intent-holdout"])
        self.assertEqual(
            dc.resolve_dataset_args(args, "intent-golden"),
            ("intent-holdout", None, False),
        )

    def test_env_fallbacks(self):
        parser = dc.make_dataset_parser("测试", "golden-kb")
        args = parser.parse_args([])
        env = {
            "EVAL_DATASET_VERSION_ID": "ver-2",
            "EVAL_OFFLINE": "1",
        }
        self.assertEqual(
            dc.resolve_dataset_args(args, "golden-kb", env=env),
            ("golden-kb", "ver-2", True),
        )


class ProvenanceFieldsTest(unittest.TestCase):
    def test_provenance_contains_required_fields(self):
        prov = {
            "datasetId": "ds-1",
            "datasetName": "golden-kb",
            "versionId": "dsv-2",
            "version": 2,
            "contentHash": "hash",
            "offline": False,
        }
        fields = dc.provenance_fields(prov)
        self.assertEqual(fields["datasetSource"], "db")
        self.assertEqual(fields["datasetProvenance"], prov)
        self.assertEqual(fields["datasetVersionId"], "dsv-2")
        self.assertEqual(fields["datasetVersion"], 2)
        self.assertEqual(fields["datasetContentHash"], "hash")
        self.assertFalse(fields["datasetOffline"])
        self.assertIn("golden-kb v2", dc.provenance_line(prov))


if __name__ == "__main__":
    unittest.main()
