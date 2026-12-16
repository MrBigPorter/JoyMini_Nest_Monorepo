import hashlib
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import dataset_client
from dataset_client import DatasetClientError, load_dataset

SECRET = "python-eval-token-never-leak-771234"


def write_valid_cache(root: Path, dataset_id: str = "ds-1", version_id: str = "ver-1"):
    entries = [
        {
            "caseId": "case-1",
            "caseVersion": 1,
            "externalKey": "knowledge:q-1",
            "question": "退款要多久",
            "answer": "",
            "expect": {},
            "tags": ["kb"],
            "expected": ["refund-policy"],
            "expectedAnswer": "7 个工作日",
            "metadata": {"domain": "refund"},
        },
        {
            "caseId": "case-2",
            "caseVersion": 1,
            "externalKey": "knowledge:q-2",
            "question": "怎么提现",
            "answer": "",
            "expect": {},
            "metadata": {"domain": "wallet"},
        },
    ]
    cases_text = "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in entries)
    sha = hashlib.sha256(cases_text.encode("utf-8")).hexdigest()
    dir_path = root / dataset_id / version_id
    dir_path.mkdir(parents=True)
    (dir_path / "cases.jsonl").write_text(cases_text, encoding="utf-8")
    meta = {
        "datasetId": dataset_id,
        "name": "golden-kb",
        "versionId": version_id,
        "version": 2,
        "contentHash": "hash-2",
        "rowCount": len(entries),
        "cacheSha256": sha,
        "fetchedAt": "2026-12-16T10:00:00.000Z",
        "active": True,
    }
    (dir_path / "meta.json").write_text(json.dumps(meta), encoding="utf-8")
    return dir_path, meta, entries


class DatasetClientTests(unittest.TestCase):
    def test_parameters_are_forwarded_to_node_cli_without_token_in_argv(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache_root = Path(tmp)
            dir_path, meta, entries = write_valid_cache(cache_root)
            payload = {
                "path": str(dir_path),
                "meta": meta,
                "casesCount": len(entries),
                "offline": True,
                "provenance": {
                    "datasetId": "ds-1",
                    "datasetName": "golden-kb",
                    "versionId": "ver-1",
                    "version": 2,
                    "contentHash": "hash-2",
                    "offline": True,
                },
            }
            completed = mock.Mock(
                returncode=0,
                stdout=json.dumps(payload),
                stderr="",
            )
            env = {
                "EVAL_TOKEN": SECRET,
                "EVAL_API_BASE_URL": "http://127.0.0.1:3000/api",
                "PATH": os.environ.get("PATH", ""),
            }
            with mock.patch.object(
                dataset_client.subprocess, "run", return_value=completed
            ) as run:
                result = load_dataset(
                    "golden-kb",
                    version_id="ver-1",
                    offline=True,
                    cache_dir=str(cache_root),
                    api_base="http://example.test/api",
                    page_size=50,
                    env=env,
                    timeout=12,
                )
            args, kwargs = run.call_args
            cmd = args[0]
            self.assertEqual(cmd[0], "node")
            self.assertTrue(cmd[1].endswith("dataset-cache.mjs"))
            pairs = {
                cmd[i]: cmd[i + 1]
                for i in range(2, len(cmd) - 1)
                if cmd[i].startswith("--") and not cmd[i + 1].startswith("--")
            }
            self.assertIn("--offline", cmd)
            self.assertEqual(pairs["--dataset"], "golden-kb")
            self.assertEqual(pairs["--version-id"], "ver-1")
            self.assertEqual(pairs["--cache-dir"], str(cache_root))
            self.assertEqual(pairs["--api-base"], "http://example.test/api")
            self.assertEqual(pairs["--page-size"], "50")
            self.assertNotIn(SECRET, " ".join(cmd))
            self.assertEqual(kwargs["env"]["EVAL_TOKEN"], SECRET)
            self.assertEqual(kwargs["timeout"], 12)
            self.assertEqual(kwargs["capture_output"], True)
            self.assertEqual(kwargs["text"], True)
            self.assertEqual(result.offline, True)
            self.assertEqual(result.path, str(dir_path))
            self.assertEqual(result.meta["versionId"], "ver-1")
            self.assertEqual(result.cases, entries)
            self.assertEqual(result.cases_count, 2)
            self.assertEqual(result.provenance["contentHash"], "hash-2")

    def test_optional_flags_are_not_sent_when_unset(self):
        completed = mock.Mock(
            returncode=0,
            stdout=json.dumps(
                {
                    "path": "/nonexistent",
                    "meta": {"versionId": "v", "rowCount": 0},
                    "casesCount": 0,
                    "offline": False,
                    "provenance": {"offline": False},
                }
            ),
            stderr="",
        )
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cases_path = root / "cases.jsonl"
            cases_path.write_text("", encoding="utf-8")
            payload = json.loads(completed.stdout)
            payload["path"] = str(root)
            payload["meta"]["rowCount"] = 0
            completed.stdout = json.dumps(payload)
            with mock.patch.object(
                dataset_client.subprocess, "run", return_value=completed
            ) as run:
                load_dataset("golden-kb")
            cmd = run.call_args.args[0]
            for flag in ("--offline", "--version-id", "--cache-dir", "--api-base", "--page-size"):
                self.assertNotIn(flag, cmd)

    def test_offline_flag_maps_from_argument_and_marks_result(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache_root = Path(tmp)
            dir_path, meta, entries = write_valid_cache(cache_root)
            payload = {
                "path": str(dir_path),
                "meta": meta,
                "casesCount": len(entries),
                "offline": True,
                "provenance": {
                    "datasetId": "ds-1",
                    "datasetName": "golden-kb",
                    "versionId": "ver-1",
                    "version": 2,
                    "contentHash": "hash-2",
                    "offline": True,
                },
            }
            completed = mock.Mock(
                returncode=0, stdout=json.dumps(payload), stderr=""
            )
            with mock.patch.object(
                dataset_client.subprocess, "run", return_value=completed
            ) as run:
                result = load_dataset(
                    "golden-kb", offline=True, cache_dir=str(cache_root)
                )
            self.assertIn("--offline", run.call_args.args[0])
            self.assertTrue(result.offline)
            self.assertTrue(result.provenance["offline"])
            self.assertEqual(len(result.cases), 2)

    def test_failure_message_redacts_token_and_has_no_secret(self):
        completed = mock.Mock(
            returncode=1,
            stdout="",
            stderr=(
                f"dataset-cache: request failed Authorization: Bearer {SECRET} "
                f"EVAL_TOKEN={SECRET}\n"
            ),
        )
        with mock.patch.object(
            dataset_client.subprocess, "run", return_value=completed
        ):
            with self.assertRaises(DatasetClientError) as ctx:
                load_dataset(
                    "golden-kb",
                    env={"EVAL_TOKEN": SECRET, "PATH": os.environ.get("PATH", "")},
                )
        message = str(ctx.exception)
        self.assertNotIn(SECRET, message)
        self.assertIn("dataset-cache", message)
        self.assertIn("exit 1", message)

    def test_invalid_stdout_json_is_reported_safely(self):
        completed = mock.Mock(
            returncode=0,
            stdout=f"not-json {SECRET}",
            stderr="",
        )
        with mock.patch.object(
            dataset_client.subprocess, "run", return_value=completed
        ):
            with self.assertRaises(DatasetClientError) as ctx:
                load_dataset("golden-kb", env={"EVAL_TOKEN": SECRET})
        self.assertNotIn(SECRET, str(ctx.exception))
        self.assertIn("invalid JSON", str(ctx.exception))

    def test_cases_count_mismatch_is_an_error(self):
        with tempfile.TemporaryDirectory() as tmp:
            dir_path, meta, entries = write_valid_cache(Path(tmp))
            payload = {
                "path": str(dir_path),
                "meta": meta,
                "casesCount": len(entries),
                "offline": True,
                "provenance": {"offline": True},
            }
            completed = mock.Mock(
                returncode=0, stdout=json.dumps(payload), stderr=""
            )
            # 破坏缓存行数校验：删掉一行但保留 meta.rowCount / casesCount
            lines = (dir_path / "cases.jsonl").read_text(encoding="utf-8").splitlines()
            (dir_path / "cases.jsonl").write_text(
                lines[0] + "\n", encoding="utf-8"
            )
            with mock.patch.object(
                dataset_client.subprocess, "run", return_value=completed
            ):
                with self.assertRaises(DatasetClientError) as ctx:
                    load_dataset("golden-kb", offline=True, cache_dir=tmp)
            self.assertIn("cases.jsonl", str(ctx.exception))

    def test_node_missing_reports_clear_error_without_token(self):
        with mock.patch.object(
            dataset_client.subprocess,
            "run",
            side_effect=FileNotFoundError(f"node missing {SECRET}"),
        ):
            with self.assertRaises(DatasetClientError) as ctx:
                load_dataset("golden-kb", env={"EVAL_TOKEN": SECRET})
        self.assertNotIn(SECRET, str(ctx.exception))
        self.assertIn("node", str(ctx.exception))

    def test_real_node_cli_offline_reads_valid_cache(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache_root = Path(tmp)
            dir_path, meta, entries = write_valid_cache(cache_root)
            result = load_dataset(
                "golden-kb",
                offline=True,
                cache_dir=str(cache_root),
                env={
                    "EVAL_TOKEN": SECRET,
                    "PATH": os.environ.get("PATH", ""),
                },
            )
            self.assertTrue(result.offline)
            self.assertEqual(result.path, str(dir_path))
            self.assertEqual(result.cases, entries)
            self.assertEqual(result.provenance, {
                "datasetId": "ds-1",
                "datasetName": "golden-kb",
                "versionId": "ver-1",
                "version": 2,
                "contentHash": "hash-2",
                "offline": True,
            })
            self.assertNotIn(SECRET, json.dumps(result.meta))

    def test_real_node_cli_offline_without_cache_fails_cleanly(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(DatasetClientError) as ctx:
                load_dataset(
                    "golden-kb",
                    offline=True,
                    cache_dir=str(Path(tmp) / "empty"),
                    env={
                        "EVAL_TOKEN": SECRET,
                        "PATH": os.environ.get("PATH", ""),
                    },
                )
            self.assertNotIn(SECRET, str(ctx.exception))
            self.assertRegex(str(ctx.exception), "offline|缓存")


if __name__ == "__main__":
    unittest.main()
