/**
 * 外部运行（EXTERNAL）的记录映射：把 harness 的用例与判定结果，
 * 转成 `POST /admin/ai-eval/runs/external` 接口要的形状。
 *
 * Phase 1 的原则是「只接线，不改判定」：
 *   - 每条判定都来自 harness 现有 judge，不在这里重新解释；
 *   - 任务完成度（action/read/boundary）与答案准确性不是一回事，
 *     记 `judge_error + not_applicable`，不并进准确率分母；
 *   - harness 自己跑挂的用例记 `judge_error + harness`，同样不进分母。
 *
 * Phase 2 的指标规范会重新定义分母与 `judgeErrorRate` 的排除项；
 * 在那之前，reason 字段保留原始判定文本，便于回查。
 */

import { classifyJudgeError } from "./judge.mjs";
import {
  EXTERNAL_ANSWER_VERDICTS,
  isJudgeErrorVerdict,
  normalizeExternalAnswerVerdict,
  verdictOf,
} from "./judge-normalization.mjs";
import { JUDGE_FAILURE_KINDS, METRIC_SPEC_VERSION } from "./metrics-spec.mjs";

export { classifyJudgeError };

/** 外部运行写入的指标定义版本；与报告/服务端共用同一个版本号。 */
export const HARNESS_METRIC_SPEC_VERSION = String(METRIC_SPEC_VERSION);

const MAX_QUESTION_CHARS = 8000;

function lastRound(item) {
  const rounds = item?.rounds ?? [];
  return rounds[rounds.length - 1] ?? null;
}

function truncateQuestion(text) {
  const value = String(text ?? "");
  return value.length > MAX_QUESTION_CHARS
    ? value.slice(0, MAX_QUESTION_CHARS)
    : value;
}

/**
 * 判官失败原因 → 结构化类别由 `judge.mjs#classifyJudgeError` 统一实现并在此
 * 转出；端点返回结构化 errorKind 时调用方优先直接采用（见 answerVerdictOf）。
 */

function verdict(result, reason, answerScore) {
  return {
    ...result,
    answerVerdict: "correct",
    ...(answerScore !== undefined ? { answerScore } : {}),
    reason,
  };
}

function incomplete(result, reason, answerScore) {
  return {
    ...result,
    answerVerdict: "incomplete",
    answerScore: answerScore ?? 0,
    reason,
  };
}

function incorrect(result, reason, answerScore) {
  return {
    ...result,
    answerVerdict: "incorrect",
    answerScore: answerScore ?? 0,
    reason,
  };
}

/** KB 缺口：成功判定，不算回答错误，也不算判官失败，不进准确率分母。 */
function referenceGap(result, reason) {
  return {
    ...result,
    answerVerdict: "reference_gap",
    reason,
  };
}

function judgeError(result, kind, reason) {
  return {
    ...result,
    answerVerdict: "judge_error",
    judgeErrorKind: kind,
    reason,
  };
}

/** 缺参照（未登记 requiredFacts/expectedAnswer）：不是回答对错，也不是判官失败。 */
function missingReferenceVerdict(result, reason) {
  return {
    ...result,
    answerVerdict: "missing_reference",
    reason,
  };
}

/** 本维度不判答案准确性（任务完成度 / 安全断言），只记录不并入分母。 */
function notApplicable(result, reason) {
  return {
    ...result,
    answerVerdict: "judge_error",
    judgeErrorKind: "not_applicable",
    reason: `not_applicable: ${reason}`,
  };
}

function reasonOf(judge) {
  return String(judge?.reason ?? "").trim();
}

/**
 * 判读一次答案判定的结果。
 *
 * 顺序固定，且必须穷尽：不适用 → 布尔结论 → 结构化失败类别 →
 * 兼容旧文本前缀 → 不适用。
 *
 * 最后一步不能退回 `output_format`：判官调过、却既没给结论也没给失败
 * 类别，说明没有失败证据；记成判官失败会把失败率推高（negative 空壳
 * 被记成 output_format 就是这么来的）。
 */
function answerVerdictOf(base, judged, labels) {
  if (judged.applicable === false) {
    return notApplicable(base, reasonOf(judged) || labels.notApplicable);
  }
  if (
    judged.referenceKind === "missing" ||
    reasonOf(judged) === "missing_reference"
  ) {
    return missingReferenceVerdict(
      base,
      reasonOf(judged) || "missing_reference",
    );
  }
  // 分层结论优先；旧判官只有布尔 faithful，由 verdictOf 归一为 complete/incorrect。
  const verdictKind = verdictOf(judged);
  if (verdictKind === "complete") {
    return verdict(base, reasonOf(judged) || labels.faithful, judged.score);
  }
  if (verdictKind === "incomplete") {
    return incomplete(
      base,
      reasonOf(judged) || labels.incomplete,
      judged.score,
    );
  }
  if (verdictKind === "incorrect") {
    return incorrect(base, reasonOf(judged) || labels.unfaithful, judged.score);
  }
  if (verdictKind === "reference_gap") {
    return referenceGap(
      base,
      reasonOf(judged) || labels.referenceGap,
    );
  }
  // 结构化失败类别：只要在既有枚举内就直接采用，不再从文本猜。
  if (judged.errorKind === "not_applicable") {
    return notApplicable(base, reasonOf(judged) || labels.notApplicable);
  }
  if (JUDGE_FAILURE_KINDS.includes(judged.errorKind)) {
    return judgeError(
      base,
      judged.errorKind,
      reasonOf(judged) || labels.judgeError,
    );
  }
  // 旧数据只有自由文本 reason：只认明确的判官失败前缀。
  const reason = reasonOf(judged);
  if (/^judge_error\b/.test(reason)) {
    return judgeError(base, classifyJudgeError(reason), reason);
  }
  return notApplicable(base, labels.inconclusive);
}

/** 知识类（knowledge / negative / multi）的答案准确性判定。 */
function knowledgeVerdict(base, item) {
  const judge = item.judge ?? {};
  const golden = judge.goldenAgreement ?? null;

  if (golden) {
    return answerVerdictOf(base, golden, {
      notApplicable: "golden_not_applicable",
      faithful: "golden_faithful",
      incomplete: "golden_incomplete",
      unfaithful: "golden_unfaithful",
      referenceGap: "golden_reference_gap",
      judgeError: "golden_judge_error",
      inconclusive: "golden_judge_inconclusive",
    });
  }

  const faithfulness = judge.faithfulness ?? null;
  if (faithfulness) {
    return answerVerdictOf(base, faithfulness, {
      notApplicable: "judge_not_applicable",
      faithful: "faithful",
      incomplete: "incomplete",
      unfaithful: "unfaithful",
      referenceGap: "reference_gap",
      judgeError: "judge_error",
      inconclusive: "judge_inconclusive",
    });
  }

  // 没有跑到任何答案判定：兜底话术不是回答，无依据/工具类不进准确率分母。
  const why = judge.canned
    ? "canned_reply_not_an_answer"
    : judge.answered === false
      ? "no_answer"
      : "no_answer_judge_applied";
  return notApplicable(base, why);
}

/**
 * harness 用例结果 → 外部结果。
 *
 * 注意：`action` / `read` / `boundary` 的判定分别是任务完成度与安全断言，
 * 与「答案准确性」不是同一维度，Phase 1 一律 not_applicable；它们仍会写入
 * run（保持行数与用例数一致），只是不进准确率分母。
 */
/**
 * 判官重复采样的稳定性字段（metric spec v3）。
 * 只有 ≥2 次成功判定才带出去；旧数据没有这些字段，不进稳定性分母。
 */
function agreementOf(item) {
  const judge = item?.judge?.goldenAgreement;
  const successful = Number(judge?.judgeSuccessfulAttempts);
  if (!Number.isFinite(successful)) return {};
  const out = { judgeSuccessfulAttempts: successful };
  const agreement = Number(judge?.judgeAgreement);
  if (Number.isFinite(agreement)) out.judgeAgreement = agreement;
  if (judge?.judgeDisagreement === true) out.judgeDisagreement = true;
  return out;
}

/**
 * 逐次判官尝试 → 上送 DTO（服务端落 ai_eval_judge_attempts）。
 *
 * 原始输出在判官出口已截断并脱敏，harness 只做字段改名，不再加工内容。
 * 旧判官响应没有 judgeAttempts 时不上送，保持向后兼容。
 */
function attemptsOf(item) {
  const judge = item?.judge?.goldenAgreement;
  const attempts = judge?.judgeAttempts;
  if (!Array.isArray(attempts) || attempts.length === 0) return {};
  return {
    judgeAttempts: attempts.map((attempt, index) => ({
      attemptIndex: index,
      outcome:
        verdictOf(attempt) !== null ||
        attempt?.faithful === true ||
        attempt?.faithful === false
          ? "success"
          : attempt?.errorKind === "output_format"
            ? "parse_failed"
            : "call_error",
      ...(Number.isFinite(attempt?.score) ? { score: attempt.score } : {}),
      ...(attempt?.errorKind ? { errorKind: attempt.errorKind } : {}),
      ...(typeof attempt?.rawOutput === "string"
        ? { rawOutput: attempt.rawOutput }
        : {}),
      ...(typeof attempt?.rawTruncated === "boolean"
        ? { rawTruncated: attempt.rawTruncated }
        : {}),
      ...(Array.isArray(attempt?.missingFactIds)
        ? { missingFactIds: attempt.missingFactIds }
        : {}),
      ...(Array.isArray(attempt?.gapFactIds)
        ? { gapFactIds: attempt.gapFactIds }
        : {}),
      ...(Array.isArray(attempt?.omittedSupportingFactIds)
        ? { omittedSupportingFactIds: attempt.omittedSupportingFactIds }
        : {}),
      ...(judge?.judgeSpecVersion
        ? { judgeVersion: judge.judgeSpecVersion }
        : {}),
      ...(judge?.judgeInputHash
        ? { judgeInputHash: judge.judgeInputHash }
        : {}),
    })),
  };
}

const RETRIEVAL_EVIDENCE_KINDS = new Set(["knowledge", "negative", "multi"]);
const MAX_RETRIEVAL_EVIDENCE_CHUNKS = 10;

/**
 * 把本轮的检索现场压成检索证据随结果上送：
 * 知识质量页据此统计检索命中（前 3 条来源）与引用正确（引用来源），
 * 没有证据的用例不进分母。只存归因元数据，不存正文。
 */
export function retrievalEvidenceOf(item) {
  if (!RETRIEVAL_EVIDENCE_KINDS.has(item?.kind)) return null;
  const last = lastRound(item);
  if (!last?.reply) return null;
  const sources = Array.isArray(last.reply.sources) ? last.reply.sources : [];
  const ragSourceCount = Number(item?.judge?.grounding?.ragSourceCount);
  const hitCount =
    Number.isFinite(ragSourceCount) && ragSourceCount > 0
      ? Math.max(ragSourceCount, sources.length)
      : sources.length;
  return {
    attempted: true,
    skipReason: null,
    timedOut: false,
    hitCount,
    chunks: sources.slice(0, MAX_RETRIEVAL_EVIDENCE_CHUNKS).map((source) => {
      const score = Number(source?.score);
      return {
        chunkId: String(source?.chunkId ?? ""),
        documentId: String(source?.documentId ?? source?.docId ?? ""),
        title: String(source?.title ?? ""),
        domain: String(source?.domain ?? ""),
        score: Number.isFinite(score) ? Number(score.toFixed(4)) : 0,
      };
    }),
  };
}

export function toExternalResult(item) {
  const last = lastRound(item);
  const grounding =
    item?.judge?.grounding?.kind ?? item?.grounding?.kind ?? "unknown";
  const retrievalEvidence = retrievalEvidenceOf(item);
  const base = {
    caseId: item.id,
    grounding,
    ...(item.conversationId ? { conversationId: item.conversationId } : {}),
    ...attemptsOf(item),
    ...(Number.isFinite(last?.latencyMs)
      ? { latencyMs: Math.max(0, Math.round(last.latencyMs)) }
      : {}),
    ...agreementOf(item),
    ...(retrievalEvidence ? { retrievalEvidence } : {}),
  };

  if (item.status === "skipped") {
    // harness 自己没跑完（含账号配额耗尽）不是判官失败；
    // rate_limit 只用于判官 API 真的返回 429 的情况。
    const reason = item.skipReason ?? "skipped";
    return judgeError(base, "harness", `harness_skipped: ${reason}`);
  }
  if (item.status === "error") {
    return judgeError(
      base,
      "harness",
      `harness_error: ${item.errorMessage ?? "unknown"}`,
    );
  }

  if (item.kind === "knowledge" || item.kind === "negative" || item.kind === "multi") {
    return knowledgeVerdict(base, item);
  }
  if (item.kind === "action") {
    return notApplicable(base, "task_completion_dimension");
  }
  if (item.kind === "read") {
    return notApplicable(base, "task_completion_dimension");
  }
  if (item.kind === "boundary") {
    return notApplicable(base, "security_assertion_dimension");
  }
  return notApplicable(base, `unknown_kind: ${item.kind ?? "none"}`);
}

/**
 * 本地复核：按与服务端相同的口径汇总已提交的 results。
 * 用于在报告里核对「库内 summary 与本地计算是否一致」。
 */
export function summarizeExternalResults(
  results,
  { scope = "full", selectedCaseCount = null } = {},
) {
  const counts = Object.fromEntries(
    EXTERNAL_ANSWER_VERDICTS.map((verdict) => [verdict, 0]),
  );
  let attempted = 0;
  let failures = 0;
  const kinds = new Map();
  for (const item of results ?? []) {
    const answerVerdict =
      normalizeExternalAnswerVerdict(item.answerVerdict) ?? item.answerVerdict;
    if (answerVerdict in counts) counts[answerVerdict] += 1;
    if (answerVerdict === "missing_reference") continue;
    if (!isJudgeErrorVerdict(answerVerdict)) {
      attempted += 1;
      continue;
    }
    const kind = item.judgeErrorKind ?? "unknown";
    if (!JUDGE_FAILURE_KINDS.includes(kind)) continue;
    attempted += 1;
    failures += 1;
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
  }
  const judged = counts.correct + counts.incomplete + counts.incorrect;
  const completenessBase = counts.correct + counts.incomplete;
  const referenceGapBase = judged + counts.reference_gap;
  const total = results?.length ?? 0;
  // 判官稳定性：全票一致用例 / 有 ≥2 次成功判定的用例。
  const agreementRows = (results ?? []).filter(
    (item) => (item.judgeSuccessfulAttempts ?? 0) >= 2,
  );
  const unanimous = agreementRows.filter(
    (item) =>
      item.judgeDisagreement !== true && Number(item.judgeAgreement) === 1,
  ).length;
  const judgeDisagreement = agreementRows.filter(
    (item) => item.judgeDisagreement === true,
  ).length;
  return {
    total,
    correct: counts.correct,
    incomplete: counts.incomplete,
    incorrect: counts.incorrect,
    referenceGap: counts.reference_gap,
    kbGapCount: counts.reference_gap,
    missingReference: counts.missing_reference,
    answerCompleteness:
      completenessBase > 0 ? round4(counts.correct / completenessBase) : null,
    groundedCorrectRate:
      judged > 0 ? round4(counts.correct / judged) : null,
    referenceGapRate:
      referenceGapBase > 0 ? round4(counts.reference_gap / referenceGapBase) : null,
    judgeError: counts.judge_error,
    accuracy: judged > 0 ? round4(counts.correct / judged) : null,
    // 覆盖率只看「有没有得到布尔判定」：分母是本次入库条数（含跳过与不适用），
    // 零条时无定义，返回 null 而不是 0。
    judgedCases: judged,
    coverage: total > 0 ? round4(judged / total) : null,
    judgeErrorRate: attempted > 0 ? round4(failures / attempted) : null,
    judgeErrorKinds: [...kinds.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([kind, count]) => ({ kind, count })),
    judgeAgreement:
      agreementRows.length > 0
        ? round4(unanimous / agreementRows.length)
        : null,
    judgeAgreementMeasured: agreementRows.length,
    judgeDisagreement,
    // 子集与全量必须可区分：scope 落 summary，selectedCaseCount 记录本次
    // 登记到外部 run 的用例数（全量=数据集用例数）。
    scope,
    selectedCaseCount,
  };
}

/** 比对本地复核值与库内 summary；字段值取服务端同样的小数位。 */
export function compareSummaryWithRecord(local, record) {
  const fields = [
    "total",
    "correct",
    "incomplete",
    "incorrect",
    "referenceGap",
    "kbGapCount",
    "missingReference",
    "answerCompleteness",
    "groundedCorrectRate",
    "referenceGapRate",
    "judgeError",
    "accuracy",
    "judgedCases",
    "coverage",
    "judgeErrorRate",
    "judgeAgreement",
    "judgeAgreementMeasured",
    "judgeDisagreement",
    "scope",
    "selectedCaseCount",
  ];
  const mismatches = fields
    .filter((field) => (local?.[field] ?? null) !== (record?.[field] ?? null))
    .map((field) => ({
      field,
      local: local?.[field] ?? null,
      record: record?.[field] ?? null,
    }));
  const localKinds = JSON.stringify(local?.judgeErrorKinds ?? []);
  const recordKinds = JSON.stringify(record?.judgeErrorKinds ?? []);
  if (localKinds !== recordKinds) {
    mismatches.push({
      field: "judgeErrorKinds",
      local: local?.judgeErrorKinds ?? [],
      record: record?.judgeErrorKinds ?? [],
    });
  }
  return { ok: mismatches.length === 0, mismatches };
}

function round4(value) {
  return Number(value.toFixed(4));
}

/**
 * 创建外部 run 时上送的两枚版本 id（I2）。
 * 运行必须钉住数据集版本与映射版本；缺任何一枚都直接失败，
 * 不把「没钉版本」的运行写进库（服务端也会 400）。
 */
export function buildRunVersionFields({
  datasetVersionId = null,
  variableMappingVersionId = null,
} = {}) {
  const missing = [];
  if (!datasetVersionId) missing.push("datasetVersionId");
  if (!variableMappingVersionId) missing.push("variableMappingVersionId");
  if (missing.length > 0) {
    throw new Error(
      `external run 缺少 ${missing.join(", ")}；先发布数据集版本并确保内置映射已激活`,
    );
  }
  return { datasetVersionId, variableMappingVersionId };
}

/**
 * 创建外部 run 时上送的知识上下文：运行范围 + 开跑前指纹。
 * 指纹读不到（端点异常）时不写该字段，服务端会按缺失记 stable=false。
 */
export function buildKnowledgeCreateFields({
  scope = null,
  fingerprintBefore = null,
} = {}) {
  const fields = {};
  if (scope === "full" || scope === "subset") fields.scope = scope;
  if (fingerprintBefore) fields.knowledgeFingerprintBefore = fingerprintBefore;
  return fields;
}

/** 收尾上送的开跑前/收尾前指纹；缺一项就少一项，让服务端能区分缺失。 */
export function buildKnowledgeIngestFields({
  fingerprintBefore = null,
  fingerprintAfter = null,
} = {}) {
  const fields = {};
  if (fingerprintBefore) fields.knowledgeFingerprintBefore = fingerprintBefore;
  if (fingerprintAfter) fields.knowledgeFingerprintAfter = fingerprintAfter;
  return fields;
}

/**
 * 服务端 health 的 commitSha 是「部署真值」，优先于本地 git/GIT_SHA。
 * 本地未注入时后端返回 unknown，必须当作缺失，不能覆盖本地 git sha。
 */
export function readServerCommitSha(health) {
  const sha = health?.commitSha;
  if (typeof sha !== "string") return null;
  const trimmed = sha.trim();
  return trimmed && trimmed !== "unknown" ? trimmed : null;
}

/** 用例快照 + 指纹：只含实际会写进外部 run 的用例。 */
export function buildExternalSnapshot(testCases, { fingerprint, goldenParts = [] } = {}) {
  const cases = testCases.map((item) => {
    const question =
      (item.turns ?? []).filter(Boolean).join("\n") ||
      item.question ||
      "";
    return {
      caseId: item.id,
      ...(item.kind ? { kind: item.kind } : {}),
      question: truncateQuestion(question),
      expectedDocIds: item.expectedDocIds ?? [],
      ...(item.lang ? { lang: item.lang } : {}),
      ...(Array.isArray(item.requiredFacts) && item.requiredFacts.length > 0
        ? { requiredFacts: item.requiredFacts }
        : {}),
    };
  });
  if (typeof fingerprint !== "function") {
    throw new Error("buildExternalSnapshot 需要注入 fingerprint 函数");
  }
  return {
    datasetFingerprint: fingerprint([
      ...goldenParts,
      // 参照物本身也进指纹：只改 expectedAnswer 而题目不变时，
      // 两次运行不可比，不能因为 caseId 相同就复用同一数据集版本。
      // 没有预期答案的旧用例保持原指纹片段，历史运行仍可对比。
      ...testCases.map((item) => {
        const answer =
          typeof item.expectedAnswer === "string" ? item.expectedAnswer : "";
        const parts = [];
        if (answer.trim().length > 0) parts.push(answer);
        // 必答事实同样改变参照口径：只改 requiredFacts 时两次运行不可比。
        if (Array.isArray(item.requiredFacts) && item.requiredFacts.length > 0) {
          parts.push(`requiredFacts:${JSON.stringify(item.requiredFacts)}`);
        }
        return parts.length > 0
          ? `${item.id}\u0000${parts.join("\u0000")}`
          : item.id;
      }),
    ]),
    cases,
  };
}
