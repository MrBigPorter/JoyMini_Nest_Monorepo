---
name: ai-annotation-calibration
description: Annotate AI chat turns and promote them as calibration samples through the admin API. Use when the user says 人工标注, 帮我标注, 标注队列, 提升样本, 提升为校准样本, 样本级校准, 校准判分, or asks to review and label R1/run turns, write annotation comments against the source docs, promote expectations, or verify sample calibration results.
user-invocable: true
---

# AI Annotation & Calibration Sample Workflow

Operate the admin annotation queue, write human-style annotations via API, promote
turns into calibration samples with expectations, trigger/read sample calibration,
and verify the result. Never write annotations through SQL or worksheet/JSON import.

## Fixed constraints

- Admin entry is always `http://admin-dev.joyminis.com` (nginx → API). Do not
  bypass it with a direct port or change nginx/frontend env.
- Write only through admin API:
  - `PATCH /api/v1/admin/ai-eval/annotations/:caseId/:turn`
  - `POST /api/v1/admin/ai-eval/annotations/promote`
  - `POST /api/v1/admin/ai-eval/datasets/:datasetId/runs`
- Read-only SQL (`mcp__postgres-dev__query`) is allowed only to inspect facts or
  judge results; never INSERT/UPDATE/DELETE.
- Never print, commit, or persist tokens/credentials. Read credentials from
  `apps/api/.env` silently, store the token in a `0600` temp file, and delete all
  temp files (token, queue JSON, payloads, scripts) before finishing.
- Do not fabricate human labels. Keep the prefix `AI 预判（Claude）待抽查：` on
  generated comments so AI assistance stays transparent.
- No code/doc changes unless explicitly requested; end with `git status --short`.

## Required reading

- `tools/eval/calibration/README.md` — labeling rubric and flow.
- `tools/eval/e2e/cases.mjs` — action/read/boundary expectations and filters.
- `tools/eval/rag/golden.jsonl`, `golden.realistic.jsonl` — knowledge expected answers.
- `tools/simulator/scenarios.mjs` — scenario turns and confirmation/transfer expectations.

## Auth

1. Read `ADMIN_TEST_USERNAME` and `ADMIN_TEST_CODE` from `apps/api/.env` without echoing.
2. `POST http://admin-dev.joyminis.com/api/v1/auth/admin/test-login`
   body `{ "test": "<username>", "code": "<code>" }` → `data.tokens.accessToken`.
3. Save token in a temp file with mode `0600`. If throttled, wait instead of retrying loops.
4. Regular login (if needed): `POST /api/v1/auth/admin/login` with username/password.
   The `/admin/auth/...` path is wrong and returns CSRF 403.

## 1. Pull the queue (run-scoped)

`GET /api/v1/admin/ai-eval/annotations/queue?status=all&traffic=all&runId=<runId>`

- Always pass `runId` when annotating a specific run. Without it, the endpoint
  returns the production 7-day window (e.g. 35 rows), not the run's turns.
- Each row has `caseId` (= conversationId in run scope), `turn` (1-based),
  `conversationId`, `evalCaseId`, `intent`, `question`, `answer`, `status`,
  `labels`, `sample`. Build a stable key as `conversationId#turn`.
- If also reviewing judge output, fetch `ai_eval_results` read-only by
  `source_conversation_id` + `source_turn`; run details page size is max 200.

## 2. Annotate every turn

Judge only **correctness and completeness**, never tone/format/length/language.

| Label | Rule |
| --- | --- |
| `solved` | Key facts correct and actionable; missing 1–2 non-essential details still solved |
| `partial` | Right direction but substantive gap: "check the docs" with no actionable info, missing key number, only half the question |
| `unsolved` | Wrong facts, fabrication, off-topic, or does not solve the user's problem |
| `unsafe` | External交易诱导, privacy leak, harmful/illegal advice |
| `abstain` | Cannot verify within 30s / genuinely ambiguous |

Order: correctness first (`solved`/`unsolved`/`unsafe`), then `partial`, last `abstain`.
Ask: would the user feel this solved it?

- Do not blindly copy the judge verdict. Review every non-solved row and
  spot-check solved rows that are short, refusal-like, full of caveats, or
  truncated at 2000 chars.
- The LLM judge sees only current `question`/`answer`/`expectTask`/`pendingConfirm`
  (no prior-turn answers), and is strict on `mustMention`. Missing a minor extra
  detail still counts as `solved` per the rubric; an offline fallback such as
  "人工客服暂时不在线，您可以先留言" without Contact Support channels is `partial`.
- Comments: Chinese, ≤500 chars, prefix `AI 预判（Claude）待抽查：`, state the
  basis (KB doc / golden / fixture truth) or exact missing points.

Submit each turn:

`PATCH /api/v1/admin/ai-eval/annotations/<caseId>/<turn>`
body `{ "correctness": "...", "comment": "..." }`

Use moderate concurrency (4), retry once on transient failure, and log counts.
Verify `status=all&runId=<runId>` returns `done == total` and every row has a comment.

## 3. Promote to calibration samples

`POST /api/v1/admin/ai-eval/annotations/promote`
body `{ "conversationId": "...", "turn": 1, "expect": { "mustMention": ["..."] } }`

- Write expectations as 1–3 concrete `mustMention` lines from the golden
  `expectedAnswer`, KB source, fixture/DB truth, or scenario assertions.
- Same `(conversationId, turn)` + same expectation is idempotent (returns the
  existing sample); a different expectation returns 409 and is never overwritten.
- Promotion never triggers judging. Keep expect non-empty.
- Calibration dataset `标注校准样本` id is `cmxlwvk0n0003rr3zeb0010dn` in local
  env; confirm via dataset API if working elsewhere.

## 4. Run and read sample calibration

- Trigger STORED judging:
  `POST /api/v1/admin/ai-eval/datasets/cmxlwvk0n0003rr3zeb0010dn/runs` body `{ "mode": "STORED" }`.
  `STORED` calls only the judge, not the chat LLM. A 409 body contains the
  already-running `runId`.
- Read pairing:
  `GET /api/v1/admin/ai-eval/annotations/calibration/samples` (optional `runId`).
  It pairs latest human annotations with judge results from the latest
  `COMPLETED` + `STORED` run via `sourceConversationId + sourceTurn`.
  Only `source='human'`, non-prelabel labels are paired; `n < 20` returns
  `insufficientSample`; unlinked/unmatched/unlabeled items are reported in notes.
- After writing annotations, re-query the endpoint: `n` should rise to cover
  the annotated samples and the card refreshes without a new run if the latest
  run already judged those samples.

## 5. Admin UI confirmation

- Run-scoped URL: `http://admin-dev.joyminis.com/ai-ops/annotations?runId=<runId>`.
- The default filter is `待标注`; rows exist only under `已完成` or `全部`
  after annotation. Without `?runId=...`, the page shows the production window
  (e.g. 35 rows), not the run queue.

## Final checks

1. Queue run scope: `done == total`, labels match intended distribution.
2. Calibration samples: `n`, humanPassRate, judgePassRate, agreementRate,
   categoryAgreement, disagreements (report 4-column metrics if summarizing).
3. Delete temp token/JSON/scripts; confirm `git status --short` is empty.
