"""Python 侧的评测数据集物化客户端。

单一实现在 `dataset-cache.mjs`（版本解析、分页下载、契约校验、原子缓存、
离线语义），这里只通过子进程复用其 CLI，避免 Node/Python 双实现漂移。

用法：
    from dataset_client import load_dataset
    result = load_dataset("golden-kb")                 # active 已发布版本
    result = load_dataset("golden-kb", version_id="x") # 钉版本
    result = load_dataset("golden-kb", offline=True)   # 仅读合法缓存

结果字段：path / meta / cases / cases_count / offline / provenance。
令牌只经环境变量传递，绝不写入命令行参数或错误信息。
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Mapping, Sequence

SCRIPT_PATH = Path(__file__).resolve().with_name("dataset-cache.mjs")
DEFAULT_TIMEOUT = 120
SECRET_ENV_KEYS = (
    "EVAL_TOKEN",
    "E2E_ADMIN_TOKEN",
    "E2E_ADMIN_TEST_CODE",
    "ADMIN_JWT_SECRET",
    "JWT_SECRET",
)
_BEARER_RE = re.compile(r"(Bearer\s+)\S+", re.IGNORECASE)


class DatasetClientError(RuntimeError):
    """数据集物化失败（消息已脱敏，不含令牌/密钥）。"""


@dataclass
class DatasetCacheResult:
    path: str
    meta: dict[str, Any]
    cases: list[dict[str, Any]]
    cases_count: int
    offline: bool
    provenance: dict[str, Any]


def _redact(text: Any, env: Mapping[str, str]) -> str:
    message = str(text if text is not None else "")
    for key in SECRET_ENV_KEYS:
        secret = env.get(key)
        if isinstance(secret, str) and len(secret) >= 4:
            message = message.replace(secret, "[redacted]")
    message = _BEARER_RE.sub(lambda match: f"{match.group(1)}[redacted]", message)
    return message


def _build_command(
    dataset: str,
    *,
    version_id: str | None,
    offline: bool,
    cache_dir: str | os.PathLike[str] | None,
    api_base: str | None,
    page_size: int | None,
) -> list[str]:
    if not isinstance(dataset, str) or not dataset.strip():
        raise DatasetClientError("dataset 不能为空")
    cmd: list[str] = ["node", str(SCRIPT_PATH), "--dataset", dataset]
    if version_id:
        cmd.extend(["--version-id", str(version_id)])
    if offline:
        cmd.append("--offline")
    if cache_dir is not None:
        cmd.extend(["--cache-dir", str(cache_dir)])
    if api_base:
        cmd.extend(["--api-base", str(api_base)])
    if page_size is not None:
        cmd.extend(["--page-size", str(page_size)])
    return cmd


def _parse_output(stdout: str, env: Mapping[str, str]) -> dict[str, Any]:
    try:
        payload = json.loads(stdout)
    except (TypeError, ValueError) as error:
        raise DatasetClientError(
            "dataset-cache CLI invalid JSON output"
        ) from None
    if not isinstance(payload, dict):
        raise DatasetClientError("dataset-cache CLI output must be a JSON object")
    path = payload.get("path")
    meta = payload.get("meta")
    cases_count = payload.get("casesCount")
    offline = payload.get("offline")
    provenance = payload.get("provenance")
    if not isinstance(path, str) or not path:
        raise DatasetClientError("dataset-cache CLI output missing path")
    if not isinstance(meta, dict):
        raise DatasetClientError("dataset-cache CLI output missing meta")
    if not isinstance(cases_count, int) or cases_count < 0:
        raise DatasetClientError("dataset-cache CLI output invalid casesCount")
    if not isinstance(offline, bool):
        raise DatasetClientError("dataset-cache CLI output invalid offline flag")
    if not isinstance(provenance, dict):
        raise DatasetClientError("dataset-cache CLI output missing provenance")
    return payload


def _read_cases(path: str, cases_count: int, meta: Mapping[str, Any]) -> list[dict[str, Any]]:
    cases_file = Path(path) / "cases.jsonl"
    try:
        text = cases_file.read_text(encoding="utf-8")
    except OSError as error:
        raise DatasetClientError(
            f"无法读取 cases.jsonl（{cases_file}）：{error.strerror or error}"
        ) from None
    rows: list[dict[str, Any]] = []
    for lineno, line in enumerate(text.splitlines(), 1):
        if not line.strip():
            continue
        try:
            row = json.loads(line)
        except ValueError:
            raise DatasetClientError(
                f"cases.jsonl 第 {lineno} 行不是合法 JSON：{cases_file}"
            ) from None
        if not isinstance(row, dict):
            raise DatasetClientError(
                f"cases.jsonl 第 {lineno} 行不是对象：{cases_file}"
            )
        rows.append(row)
    if len(rows) != cases_count:
        raise DatasetClientError(
            f"cases.jsonl 行数 {len(rows)} 与 CLI casesCount {cases_count} 不一致"
        )
    meta_row_count = meta.get("rowCount")
    if isinstance(meta_row_count, int) and len(rows) != meta_row_count:
        raise DatasetClientError(
            f"cases.jsonl 行数 {len(rows)} 与 meta.rowCount {meta_row_count} 不一致"
        )
    return rows


def load_dataset(
    dataset: str,
    *,
    version_id: str | None = None,
    offline: bool = False,
    cache_dir: str | os.PathLike[str] | None = None,
    api_base: str | None = None,
    page_size: int | None = None,
    env: Mapping[str, str] | None = None,
    timeout: int | float = DEFAULT_TIMEOUT,
    node_bin: str = "node",
) -> DatasetCacheResult:
    """通过 Node CLI 物化数据集缓存并返回用例与 provenance。"""
    merged_env: dict[str, str] = os.environ.copy()
    if env:
        merged_env.update({str(k): str(v) for k, v in env.items() if v is not None})
    cmd = _build_command(
        dataset,
        version_id=version_id,
        offline=offline,
        cache_dir=cache_dir,
        api_base=api_base,
        page_size=page_size,
    )
    cmd[0] = node_bin
    try:
        completed = subprocess.run(
            cmd,
            env=merged_env,
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
        )
    except FileNotFoundError as error:
        raise DatasetClientError(
            f"无法执行 node（dataset-cache CLI）：{_redact(error, merged_env)}"
        ) from None
    except subprocess.TimeoutExpired:
        raise DatasetClientError(
            f"dataset-cache CLI 超时（{timeout}s）"
        ) from None
    except OSError as error:
        raise DatasetClientError(
            f"无法执行 dataset-cache CLI：{_redact(error, merged_env)}"
        ) from None

    if completed.returncode != 0:
        detail = _redact(
            (completed.stderr or completed.stdout or "").strip(), merged_env
        )
        if len(detail) > 2000:
            detail = detail[:2000] + "…"
        raise DatasetClientError(
            f"dataset-cache CLI 失败 (exit {completed.returncode})：{detail}"
        )

    payload = _parse_output(completed.stdout or "", merged_env)
    cases = _read_cases(payload["path"], payload["casesCount"], payload["meta"])
    return DatasetCacheResult(
        path=payload["path"],
        meta=payload["meta"],
        cases=cases,
        cases_count=payload["casesCount"],
        offline=payload["offline"],
        provenance=payload["provenance"],
    )


# ---------------------------------------------------------------------------
# 公共信封 → 各套件旧结构适配
# ---------------------------------------------------------------------------


def _case_id(row: Mapping[str, Any]) -> str:
    for key in ("externalKey", "caseId"):
        value = row.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return ""


def _strip_knowledge_prefix(value: str) -> str:
    return value[len("knowledge:"):] if value.startswith("knowledge:") else value


def _string_list(value: Any) -> list[str]:
    if not isinstance(value, (list, tuple)):
        return []
    return [str(item) for item in value if str(item).strip()]


def _as_dict(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def adapt_rag_case(row: Mapping[str, Any]) -> dict[str, Any]:
    raw_id = _case_id(row)
    if not raw_id:
        raise ValueError("RAG 用例缺少 externalKey/caseId")
    meta = _as_dict(row.get("metadata"))
    expect = _as_dict(row.get("expect"))
    e2e_id = meta.get("e2eCaseId")
    if isinstance(e2e_id, str) and e2e_id.strip():
        raw_id = e2e_id.strip()
    case_id = _strip_knowledge_prefix(raw_id)

    expected = row.get("expected")
    if isinstance(expected, list):
        expected_doc_ids = _string_list(expected)
    else:
        fallback = expect.get("expectedDocIds", meta.get("expectedDocIds"))
        expected_doc_ids = _string_list(fallback)

    item: dict[str, Any] = {
        "id": case_id,
        "query": str(row.get("question") or ""),
        "expectedDocIds": expected_doc_ids,
        "domain": str(meta.get("domain") or "unknown"),
        "lang": str(meta.get("lang") or "mixed"),
        "sourceType": str(meta.get("sourceType") or "typical"),
    }
    expected_answer = row.get("expectedAnswer")
    if isinstance(expected_answer, str) and expected_answer.strip():
        item["expectedAnswer"] = expected_answer
    note = meta.get("note")
    if isinstance(note, str) and note:
        item["note"] = note
    expected_layers = expect.get("expectedLayers", meta.get("expectedLayers"))
    if isinstance(expected_layers, list):
        item["expectedLayers"] = expected_layers
    return item


def adapt_intent_case(row: Mapping[str, Any]) -> dict[str, Any]:
    case_id = _case_id(row)
    if not case_id:
        raise ValueError("意图用例缺少 externalKey/caseId")
    expect = _as_dict(row.get("expect"))
    label = expect.get("intent", expect.get("label", expect.get("expect")))
    if not isinstance(label, str) or not label.strip():
        raise ValueError(f"意图用例 {case_id} 缺少 expect.intent")
    meta = _as_dict(row.get("metadata"))
    item: dict[str, Any] = {
        "id": case_id,
        "input": str(row.get("question") or ""),
        "expect": label.strip(),
    }
    tags = _string_list(row.get("tags"))
    if tags:
        item["tags"] = tags
    note = meta.get("note")
    if isinstance(note, str) and note:
        item["note"] = note
    return item


def adapt_task_case(row: Mapping[str, Any]) -> dict[str, Any]:
    case_id = _case_id(row)
    if not case_id:
        raise ValueError("任务用例缺少 externalKey/caseId")
    expect = _as_dict(row.get("expect"))
    label = expect.get("intent", expect.get("label", expect.get("expect")))
    expected = _as_dict(row.get("expected"))
    expect_task = expect.get("expectTask")
    if not isinstance(expect_task, dict):
        expect_task = expected.get("expectTask")
    meta = _as_dict(row.get("metadata"))
    item: dict[str, Any] = {
        "id": case_id,
        "input": str(row.get("question") or ""),
    }
    if isinstance(label, str) and label.strip():
        item["expect"] = label.strip()
    tags = _string_list(row.get("tags"))
    if tags:
        item["tags"] = tags
    note = meta.get("note")
    if isinstance(note, str) and note:
        item["note"] = note
    fixtures = meta.get("fixtures")
    if isinstance(fixtures, (dict, list)):
        item["fixtures"] = fixtures
    if isinstance(expect_task, dict):
        item["expectTask"] = expect_task
    return item


_CONVERSATION_META_FIELDS = (
    "datasetVersion",
    "source",
    "language",
    "intent",
    "channel",
    "note",
    "fixtures",
    "turns",
    "conversationExpect",
)


def adapt_conversation_case(row: Mapping[str, Any]) -> dict[str, Any]:
    case_id = _case_id(row)
    if not case_id:
        raise ValueError("会话用例缺少 externalKey/caseId")
    meta = _as_dict(row.get("metadata"))
    item: dict[str, Any] = {"id": case_id}
    for field in _CONVERSATION_META_FIELDS:
        if field in meta and meta[field] is not None:
            item[field] = meta[field]
    tags = _string_list(row.get("tags"))
    if tags:
        item["tags"] = tags
    return item


ADAPTERS: dict[str, Callable[[Mapping[str, Any]], dict[str, Any]]] = {
    "rag": adapt_rag_case,
    "intent": adapt_intent_case,
    "task": adapt_task_case,
    "conversation": adapt_conversation_case,
}


# ---------------------------------------------------------------------------
# 统一 CLI 参数与 provenance
# ---------------------------------------------------------------------------


def add_dataset_arguments(
    parser: argparse.ArgumentParser,
    default_dataset: str,
    legacy_flags: Sequence[str] = (),
) -> None:
    """统一加入 --dataset/--version-id/--offline 与旧参数别名。"""
    parser.add_argument(
        "--dataset",
        default=None,
        help=f"数据集名或 id（默认 {default_dataset}）",
    )
    for flag in legacy_flags:
        parser.add_argument(
            flag,
            dest="dataset",
            default=argparse.SUPPRESS,
            help=argparse.SUPPRESS,
        )
    parser.add_argument(
        "--version-id",
        default=None,
        help="钉住已发布版本 id（默认 active 版本；也可用 EVAL_DATASET_VERSION_ID）",
    )
    parser.add_argument(
        "--offline",
        action="store_true",
        help="仅读本地合法缓存，不访问后端（也可用 EVAL_OFFLINE=1）",
    )


def make_dataset_parser(
    description: str,
    default_dataset: str,
    legacy_flags: Sequence[str] = (),
) -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=description)
    add_dataset_arguments(parser, default_dataset, legacy_flags=legacy_flags)
    return parser


def resolve_dataset_args(
    args: argparse.Namespace,
    default_dataset: str,
    env: Mapping[str, str] | None = None,
) -> tuple[str, str | None, bool]:
    """解析统一的 dataset/version/offline 参数，环境变量作为兜底。"""
    environ = os.environ if env is None else env
    dataset = getattr(args, "dataset", None)
    if not isinstance(dataset, str) or not dataset.strip():
        dataset = default_dataset
    version_id = getattr(args, "version_id", None)
    if not isinstance(version_id, str) or not version_id.strip():
        version_id = (
            environ.get("EVAL_DATASET_VERSION_ID")
            or environ.get("EVAL_VERSION_ID")
            or None
        )
    if isinstance(version_id, str):
        version_id = version_id.strip() or None
    offline_flag = bool(getattr(args, "offline", False))
    offline_env = str(environ.get("EVAL_OFFLINE", "")).strip().lower() in (
        "1",
        "true",
        "yes",
    )
    return dataset.strip(), version_id, offline_flag or offline_env


def provenance_fields(provenance: Mapping[str, Any] | None) -> dict[str, Any]:
    prov = dict(provenance or {})
    normalized = {
        "datasetId": prov.get("datasetId"),
        "datasetName": prov.get("datasetName"),
        "versionId": prov.get("versionId"),
        "version": prov.get("version"),
        "contentHash": prov.get("contentHash"),
        "offline": bool(prov.get("offline")),
    }
    return {
        "datasetSource": "db",
        "datasetProvenance": normalized,
        "datasetVersionId": normalized["versionId"],
        "datasetVersion": normalized["version"],
        "datasetContentHash": normalized["contentHash"],
        "datasetOffline": normalized["offline"],
    }


def provenance_line(provenance: Mapping[str, Any] | None) -> str:
    prov = dict(provenance or {})
    name = prov.get("datasetName") or prov.get("datasetId") or "?"
    version = prov.get("version")
    version_id = prov.get("versionId") or "?"
    content_hash = prov.get("contentHash") or "?"
    if isinstance(content_hash, str) and len(content_hash) > 12:
        content_hash = content_hash[:12]
    offline = "offline" if prov.get("offline") else "online"
    return (
        f"数据集 {name} v{version}（{version_id}，hash {content_hash}，{offline}）"
    )


@dataclass
class AdaptedDataset:
    dataset: str
    path: str
    meta: dict[str, Any]
    cases: list[dict[str, Any]]
    cases_count: int
    offline: bool
    provenance: dict[str, Any]
    raw: DatasetCacheResult


def load_adapted_dataset(
    dataset: str,
    adapter: str | Callable[[Mapping[str, Any]], dict[str, Any]],
    *,
    version_id: str | None = None,
    offline: bool = False,
    cache_dir: str | os.PathLike[str] | None = None,
    api_base: str | None = None,
    page_size: int | None = None,
    env: Mapping[str, str] | None = None,
    timeout: int | float = DEFAULT_TIMEOUT,
    node_bin: str = "node",
) -> AdaptedDataset:
    """加载公共信封数据集并适配为各入口旧结构。"""
    adapt = ADAPTERS[adapter] if isinstance(adapter, str) else adapter
    result = load_dataset(
        dataset,
        version_id=version_id,
        offline=offline,
        cache_dir=cache_dir,
        api_base=api_base,
        page_size=page_size,
        env=env,
        timeout=timeout,
        node_bin=node_bin,
    )
    cases: list[dict[str, Any]] = []
    for index, row in enumerate(result.cases, 1):
        try:
            cases.append(adapt(row))
        except ValueError as error:
            raise DatasetClientError(f"用例适配失败（第 {index} 行）：{error}") from None
    return AdaptedDataset(
        dataset=dataset,
        path=result.path,
        meta=result.meta,
        cases=cases,
        cases_count=len(cases),
        offline=result.offline,
        provenance=result.provenance,
        raw=result,
    )


def load_dataset_for_cli(
    args: argparse.Namespace,
    adapter: str | Callable[[Mapping[str, Any]], dict[str, Any]],
    default_dataset: str,
    *,
    env: Mapping[str, str] | None = None,
    cache_dir: str | os.PathLike[str] | None = None,
    api_base: str | None = None,
) -> AdaptedDataset:
    """按 CLI 参数加载并适配数据集。"""
    dataset, version_id, offline = resolve_dataset_args(
        args, default_dataset, env=env
    )
    return load_adapted_dataset(
        dataset,
        adapter,
        version_id=version_id,
        offline=offline,
        cache_dir=cache_dir,
        api_base=api_base,
        env=env,
    )
