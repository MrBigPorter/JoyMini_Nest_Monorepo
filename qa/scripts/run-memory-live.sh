#!/usr/bin/env bash
# 运行记忆召回 A/B（真实 LLM，走产品 SSE 链路）。
#
# 实际执行 qa/scripts/memory-ab.mjs：
#   - 请求运行中的本地 API（MEMORY_AB_API_BASE，默认 http://localhost:3000/api）
#   - 用 dev/QA 库播种与校验记忆（MEMORY_AB_DATABASE_URL 必填）
#   - 自带 DeepSeek 低谷时段门禁：本地 12:00–13:59、18:00–次日 08:59，
#     窗外需显式 --force
#
# 用法：
#   MEMORY_AB_DATABASE_URL=... bash qa/scripts/run-memory-live.sh [--force|--dry-run|--smoke]
#
# 产物：qa/reports/memory-ab.json（已脱敏：不含回答原文、手机号、令牌或库地址）。
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_ROOT"

exec node qa/scripts/memory-ab.mjs "$@"
