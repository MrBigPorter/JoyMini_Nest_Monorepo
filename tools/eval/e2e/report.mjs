/**
 * 汇总与报告。所有比率都写「分子/分母 + Wilson 95% 区间」，
 * 不把忠实度（A）冒充正确率（B），也不把 skip 算成失败。
 */
import fs from "node:fs";
import path from "node:path";

import { cannedReplyCheck } from "./judge.mjs";
import {
  isAnswerVerdictIncomplete,
  isAnswerVerdictIncorrect,
  normalizeJudgeStringList,
} from "./judge-normalization.mjs";
import {
  answeredRate,
  formatRate,
  hasRepeatEvidence,
  hitAt3Rate,
  isApplicableJudged,
  isJudgeError,
  isJudged,
  isMissingReference,
  isReferenceGap,
  judgeAgreement,
  judgeErrorKinds,
  judgeErrorRate,
  judgeModelAgreement,
  coverageGateBreakdown,
  METRIC_FAMILY,
  METRIC_SPEC_VERSION,
  metricFamilyForMetricSpec,
  percentile,
  p95Latency,
  rate,
  v6Diagnostics,
  verdictBreakdown,
  verdictOf,
  wilson,
} from "./metrics-spec.mjs";
import { judgePromptVersionForSpec } from "./run-context.mjs";

// 指标实现集中在 metrics-spec.mjs；这里保留同名导出，兼容已有调用方与测试。
export {
  formatRate,
  METRIC_SPEC_VERSION,
  percentile,
  rate,
  wilson,
} from "./metrics-spec.mjs";

function countBy(list, getKey) {
  const map = new Map();
  for (const item of list) {
    const key = getKey(item) ?? "unknown";
    map.set(key, (map.get(key) ?? 0) + 1);
  }
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([key, count]) => ({ key, count }));
}

/** 回答内容是否是兜底话术（不依赖存储字段，老报告也能重算）。 */
function isCannedCase(item) {
  const rounds = item?.rounds ?? [];
  const content = rounds[rounds.length - 1]?.reply?.content ?? "";
  // 有原文就按当前规则重算：老报告存的是旧判定（子串命中整段），
  // 直接信 judge.canned 会把「答案 + 转人工通知」一直算成兜底。
  if (content) return cannedReplyCheck(content).canned;
  return item?.judge?.canned === true;
}

/**
 * 判 B 的结果：重判报告读 `item.rejudge`（v3 合并口径），实时运行读 `item.judge`。
 * 两套数据都保留，旧报告仍能原样渲染。
 */
function goldenJudgeOf(item) {
  return item?.rejudge?.goldenAgreement ?? item?.judge?.goldenAgreement ?? null;
}

/** 契约必答事实 ID：新判官给 missingFactIds/gapFactIds，旧判定回退文本列表。 */
function judgeFactIdsOf(judge, primaryKey, legacyKey) {
  return normalizeJudgeStringList(judge?.[primaryKey] ?? judge?.[legacyKey]);
}

/** 一条用例的依据来源：优先用 traces 标记，老数据按是否引用推断。 */
function groundingKind(item) {
  const kind =
    item?.rejudge?.basis ?? item?.judge?.grounding?.kind ?? item?.grounding?.kind;
  if (kind) return kind;
  const cited = (item?.judge?.retrieval?.citedDocIds ?? []).length > 0;
  return cited ? "kb" : "unknown";
}

/** 判官错误率阈值：与基线登记规则共用同一环境变量。 */
function judgeErrorThreshold() {
  const raw = Number(process.env.EVAL_MAX_JUDGE_ERROR_RATE);
  return Number.isFinite(raw) && raw >= 0 ? raw : 0.02;
}

/** 判官一致性阈值：与 promote 共用同一环境变量（默认 95%）。 */
function judgeAgreementThreshold() {
  const raw = Number(process.env.EVAL_MIN_JUDGE_AGREEMENT);
  return Number.isFinite(raw) && raw >= 0 && raw <= 1 ? raw : 0.95;
}

/** 动作用例的失败原因：把卡片字段断言的缺口写成一句人话。 */
function cardCheckDetail(checks) {
  const reasons = [];
  if (!checks.cardShown) reasons.push("没有确认卡片");
  else {
    if (!checks.actionOk) reasons.push("卡片动作不匹配");
    if (!checks.titleOk) reasons.push("缺少确认标题");
  }
  if (!checks.fieldsOk) {
    reasons.push(`卡片缺少关键参数：${(checks.missingFields ?? []).join("、")}`);
  }
  if (checks.otpOk === false) reasons.push("缺少 OTP 标识");
  return reasons.join("；");
}

/** 把一次运行的结果整理成指标；纯函数，方便单测。 */
export function summarize(cases, options = {}) {
  const metricSpecVersion =
    options.metricSpecVersion ?? METRIC_SPEC_VERSION;
  const metricFamily =
    options.metricFamily ?? metricFamilyForMetricSpec(metricSpecVersion);
  const ok = cases.filter((item) => item.status === "ok");
  const skipped = cases.filter((item) => item.status === "skipped");
  const errored = cases.filter((item) => item.status === "error");

  const knowledge = ok.filter((item) => item.kind === "knowledge");
  const negatives = ok.filter((item) => item.kind === "negative");
  const multi = ok.filter((item) => item.kind === "multi");
  const actions = ok.filter((item) => item.kind === "action");
  const reads = ok.filter((item) => item.kind === "read");
  const boundaries = ok.filter((item) => item.kind === "boundary");

  const knowledgeAnswered = knowledge.filter((item) => item.judge?.answered);
  const knowledgeJudged = knowledge.filter((item) =>
    isJudged(item.judge?.faithfulness),
  );
  // 只统计「判得动」的：工具类/无依据类标了 applicable=false，不进准确率分母
  const goldenJudged = knowledge.filter((item) =>
    isApplicableJudged(goldenJudgeOf(item)),
  );
  // v3 严格口径诊断：rejudge 显式加 --with-strict 时才有值。
  // 只给 golden，仅用于对照，不参与主准确率与基线验收。
  const strictJudged = knowledge.filter((item) =>
    isApplicableJudged(item?.rejudge?.strictAgreement),
  );
  const strictFaithful = strictJudged.filter(
    (item) => item.rejudge.strictAgreement.faithful === true,
  ).length;
  const judgeStability = judgeAgreement(knowledge.map(goldenJudgeOf));
  // v7 / answer_accuracy-v5：分层结论分维度记账；reference_gap / missing_reference /
  // judge_error 不进准确率分母；coverageGate 单列分账。
  const goldenVerdicts = verdictBreakdown(knowledge.map(goldenJudgeOf));
  // answer_accuracy-v6 诊断：只算已判定且 requiredFacts 为 v2 的用例，
  // 不参与 verdict 统计与放行指标。
  const v6Diag = v6Diagnostics(ok);
  const knowledgeRealAnswered = knowledge.filter((item) => {
    const last = item.rounds?.[item.rounds?.length - 1];
    return Boolean(last?.reply?.content) && !isCannedCase(item);
  });
  // 依据分型来自哪里：运行时 trace metadata（新）还是按 traces/spans 推断（旧）。
  const groundingSource = { trace_metadata: 0, inferred: 0, unknown: 0 };
  for (const item of knowledge) {
    const source =
      item?.judge?.grounding?.source ?? item?.grounding?.source ?? null;
    if (source === "trace_metadata") groundingSource.trace_metadata += 1;
    else if (source === "inferred") groundingSource.inferred += 1;
    else groundingSource.unknown += 1;
  }
  // 发布门禁决定分布（mode 取自 trace：shadow 只观察，enforce 会改回复）
  const groundingGate = { allow: 0, degrade: 0, unknown: 0, mode: null };
  for (const item of knowledge) {
    const mode = item?.groundingGate?.mode;
    if (mode && !groundingGate.mode) groundingGate.mode = mode;
    const decision = item?.groundingGate?.decision;
    if (decision === "allow") groundingGate.allow += 1;
    else if (decision === "degrade") groundingGate.degrade += 1;
    else groundingGate.unknown += 1;
  }
  // 执行路径分组：知识用例有的走检索，有的被模板/工具/澄清提前接住，有的是兜底。
  // 四类互斥、总和恒等于知识用例数；Hit@3 主口径不变，另给「走检索子集」诊断数。
  const executionBuckets = {
    retrieved: 0,
    noRetrievalAnswered: 0,
    canned: 0,
    unanswered: 0,
  };
  const noRetrievalIntents = new Map();
  for (const item of knowledge) {
    const ragSourceCount = Number(
      item?.judge?.grounding?.ragSourceCount ?? 0,
    );
    if (ragSourceCount > 0) {
      executionBuckets.retrieved += 1;
    } else if (isCannedCase(item)) {
      executionBuckets.canned += 1;
    } else if (item?.judge?.answered === true) {
      executionBuckets.noRetrievalAnswered += 1;
      const intent = item?.judge?.grounding?.intent ?? "unknown";
      noRetrievalIntents.set(intent, (noRetrievalIntents.get(intent) ?? 0) + 1);
    } else {
      executionBuckets.unanswered += 1;
    }
  }
  // 诊断口径：只在真正走了检索的用例里看 Hit@3，避免设计上不检索的用例
  // 把「检索坏了」和「按设计没检索」混成一个数。全量主口径不变。
  const hitAt3RetrievedJudged = knowledge.filter(
    (item) =>
      Array.isArray(item?.expectedDocIds) &&
      item.expectedDocIds.length > 0 &&
      item?.judge?.retrieval !== undefined &&
      Number(item?.judge?.grounding?.ragSourceCount ?? 0) > 0,
  );
  const hitAt3Retrieved = rate(
    hitAt3RetrievedJudged.filter((item) => item.judge.retrieval.hitAt3).length,
    hitAt3RetrievedJudged.length,
  );
  const byGrounding = {};
  for (const kind of ["kb", "tool", "none", "fallback", "unknown"]) {
    const group = knowledge.filter((item) => groundingKind(item) === kind);
    const score = verdictBreakdown(group.map(goldenJudgeOf));
    byGrounding[kind] = {
      total: group.length,
      judged: score.judged,
      faithful: score.complete,
      complete: score.complete,
      incomplete: score.incomplete,
      incorrect: score.incorrect,
      referenceGap: score.referenceGap,
      kbGapCount: score.kbGapCount,
      verdictCounts: score.verdictCounts,
      answerCompleteness: score.answerCompleteness,
      groundedCorrectRate: score.groundedCorrectRate,
      referenceGapRate: score.referenceGapRate,
      accuracy: score.groundedCorrectRate,
      /** 缺预期答案：既不是判官失败，也不是回答错误，单独计数。 */
      missingReference: score.missingReference,
      judgeErrors: group.filter((item) => isJudgeError(goldenJudgeOf(item)))
        .length,
    };
  }
  // 缺参照不并入「判错」：准确率分母已经在 verdictBreakdown 里排除，这里只留计数与版本提示。
  const missingReferenceTotal = knowledge.filter((item) =>
    isMissingReference(goldenJudgeOf(item)),
  ).length;
  const referenceVersions = [
    ...new Set(
      knowledge
        .map(goldenJudgeOf)
        .filter(Boolean)
        .map((judge) => judge.judgePromptVersion)
        .filter((version) => typeof version === "string" && version.length > 0),
    ),
  ].sort();
  const judgeSpecVersions = [
    ...new Set(
      knowledge
        .map(goldenJudgeOf)
        .filter(Boolean)
        .map((judge) => judge.judgeSpecVersion)
        .filter((version) => typeof version === "string" && version.length > 0),
    ),
  ].sort();
  const evidenceRoles = {
    measured: 0,
    goldenSources: 0,
    citedSources: 0,
    missingCitedSources: 0,
  };
  for (const judge of knowledge.map(goldenJudgeOf).filter(Boolean)) {
    if (judge.evidenceRoles && typeof judge.evidenceRoles === "object") {
      evidenceRoles.measured += 1;
      evidenceRoles.goldenSources += Number(judge.evidenceRoles.golden ?? 0);
      evidenceRoles.citedSources += Number(judge.evidenceRoles.cited ?? 0);
    }
    evidenceRoles.missingCitedSources += Number(
      judge.missingCitedSources ?? 0,
    );
  }
  // 判 B 未通过的知识库用例，按「是谁的问题」粗分：
  //   仅联系方式不一致（脱敏相关）/ 内容与文档不符。
  // v3 判官已看到回答实际引用的文档，所以不再有「golden 文档集不全」这一类；
  // 判 false 就意味着判官在看到的全部来源里找不到支持。
  const kbFailures = knowledge.filter(
    (item) =>
      groundingKind(item) === "kb" &&
      isApplicableJudged(goldenJudgeOf(item)) &&
      isAnswerVerdictIncorrect(verdictOf(goldenJudgeOf(item))),
  );
  // 回答忠实但漏掉 KB 可支持的事实：单列，不是 incorrect。
  const kbIncomplete = knowledge.filter(
    (item) =>
      groundingKind(item) === "kb" &&
      isApplicableJudged(goldenJudgeOf(item)) &&
      isAnswerVerdictIncomplete(verdictOf(goldenJudgeOf(item))),
  );
  // 目标事实在 KB 无出处：KB 内容缺口清单，不计入准确率分母。
  const kbGaps = knowledge.filter(
    (item) => groundingKind(item) === "kb" && isReferenceGap(goldenJudgeOf(item)),
  );
  const failureBuckets = { piiMasked: [], contentMismatch: [] };
  for (const item of kbFailures) {
    const last = item.rounds?.[item.rounds.length - 1];
    const content = String(last?.reply?.content ?? "");
    const claims = goldenJudgeOf(item)?.unsupportedClaims ?? [];
    // 「脱敏伪差异」必须满足两个条件：回答里出现了被打码的邮箱，
    // 且判官列出的不支持点全部集中在联系方式上。只看到打码就归类，
    // 会把 r79/rz28 这类真错误（权利归属错误，回答里恰好也有邮箱）洗成测量误差。
    const maskedContactOnly =
      /[a-z]\*{3}@/i.test(content) &&
      claims.length > 0 &&
      claims.every((claim) => /@|(?:\+?63|0)9\d{2}/.test(String(claim)));
    if (maskedContactOnly) failureBuckets.piiMasked.push(item.id);
    else failureBuckets.contentMismatch.push(item.id);
  }

  const languageJudged = cases.filter(
    (item) =>
      item.status === "ok" && item.judge?.language?.skipped === false,
  );

  const latencies = ok.flatMap((item) =>
    (item.rounds ?? [])
      .map((round) => round.latencyMs)
      .filter((value) => Number.isFinite(value)),
  );

  const multiSecond = multi.filter((item) => item.rounds?.length >= 2);
  const multiSecondAnswered = multiSecond.filter(
    (item) => Boolean(item.rounds[1]?.reply?.content),
  );
  const multiSecondReal = multiSecond.filter((item) => {
    const content = item.rounds[1]?.reply?.content ?? "";
    return Boolean(content) && !cannedReplyCheck(content).canned;
  });

  const readJudged = reads.filter(
    (item) => item.judge?.taskJudge?.verdict,
  );

  const judgeObjects = ok
    .flatMap((item) => [
      item.judge?.faithfulness,
      item.judge?.goldenAgreement,
      item.rejudge?.goldenAgreement,
      item.rejudge?.strictAgreement,
    ])
    .filter(Boolean);
  const judgeFailure = judgeErrorRate(judgeObjects);
  const maxJudgeErrorRate = judgeErrorThreshold();
  const judgeErrorRatio =
    judgeFailure.attempted === 0
      ? 0
      : judgeFailure.failures / judgeFailure.attempted;
  const judgeErrors = {
    ...judgeFailure,
    kinds: judgeErrorKinds(judgeObjects),
    threshold: maxJudgeErrorRate,
    /** 超过阈值：本轮只能当诊断跑，不得登记基线（METRICS.md §4）。 */
    diagnosticOnly: judgeErrorRatio > maxJudgeErrorRate,
  };

  return {
    metricSpecVersion,
    metricFamily,
    judgeErrors,
    /** 运行级覆盖闸门分账；依赖失败计入可靠性，不混入回答质量分母。 */
    coverageGate: coverageGateBreakdown(cases.map((item) => item?.answerPlan)),
    totals: {
      cases: cases.length,
      ok: ok.length,
      skipped: skipped.length,
      errored: errored.length,
    },
    knowledge: {
      answered: rate(knowledgeAnswered.length, knowledge.length),
      /** 真实回答率：排除兜底话术。兜底是「转人工」，不是回答了问题。 */
      realAnswered: answeredRate(knowledge),
      canned: rate(
        knowledge.filter((item) => isCannedCase(item)).length,
        knowledge.length,
      ),
      /** 执行路径分组：检索 / 未检索但作答 / 兜底 / 未作答，四类互斥 */
      execution: {
        total: knowledge.length,
        ...executionBuckets,
        noRetrievalIntents: [...noRetrievalIntents.entries()]
          .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
          .map(([key, count]) => ({ key, count })),
      },
      /** 按依据来源分组：kb 才是知识准确率的分母 */
      byGrounding,
      /** answer_accuracy-v5 分维度指标：reference_gap / missing_reference / judge_error 不进准确率分母。 */
      verdictCounts: goldenVerdicts.verdictCounts,
      answerCompleteness: goldenVerdicts.answerCompleteness,
      groundedCorrectRate: goldenVerdicts.groundedCorrectRate,
      mustHaveCompleteness: goldenVerdicts.mustHaveCompleteness,
      mustHaveGroundedCorrectRate: goldenVerdicts.mustHaveGroundedCorrectRate,
      /** v6 诊断指标（不参与放行/基线）：分母为 0 时为 null（显示 N/A）。 */
      supportingCoverage: v6Diag.supportingCoverage,
      factCoverage: v6Diag.factCoverage,
      supportingCoverageCounts: v6Diag.supportingCoverageCounts,
      factCoverageCounts: v6Diag.factCoverageCounts,
      omittedSupportingFactIds: v6Diag.omittedSupportingFactIds,
      kbGapCount: goldenVerdicts.kbGapCount,
      referenceGapRate: goldenVerdicts.referenceGapRate,
      /** 缺预期答案的条数：不进准确率分母，也不是判官失败。 */
      missingReference: missingReferenceTotal,
      /** 判 B 实际用过的提示词版本：用于提示参照口径（correctness-v1 = 预期答案）。 */
      referenceVersions,
      /** 判官输入规范版本（v7 = KB 唯一权威；v6 = 证据感知）。 */
      judgeSpecVersions,
      /** v6/v7 证据角色与缺失引用统计。 */
      evidenceRoles,
      /** 分型数据来源：trace 直接落库 vs 旧数据反推 */
      groundingSource,
      /** 门禁决定：shadow 阶段 used 来复核误降级 */
      groundingGate,
      toolNotApplicable: byGrounding.tool.total,
      ungrounded: byGrounding.none.total,
      /** 判 B 未通过的 KB 用例粗分（仅联系方式不一致 / 内容不符） */
      failures: {
        total: kbFailures.length,
        ...failureBuckets,
      },
      /** 忠实但漏事实（incomplete）：不是 incorrect。 */
      incomplete: {
        total: kbIncomplete.length,
        ids: kbIncomplete.map((item) => item.id),
        missingFactIds: kbIncomplete.map((item) => ({
          id: item.id,
          missingFactIds: judgeFactIdsOf(
            goldenJudgeOf(item),
            "missingFactIds",
            "missingFacts",
          ),
        })),
      },
      /** KB 缺口（reference_gap）：交给内容 owner，不计回答错误。 */
      kbGaps: {
        total: kbGaps.length,
        ids: kbGaps.map((item) => item.id),
        gapFactIds: kbGaps.map((item) => ({
          id: item.id,
          gapFactIds: judgeFactIdsOf(
            goldenJudgeOf(item),
            "gapFactIds",
            "gapFacts",
          ),
        })),
      },
      /** 严格 golden-only 口径（仅 --with-strict；只作诊断，不用于验收） */
      strictGolden:
        strictJudged.length > 0
          ? {
              judged: strictJudged.length,
              faithful: strictFaithful,
              accuracy: rate(strictFaithful, strictJudged.length),
              failures: strictJudged
                .filter(
                  (item) => item.rejudge.strictAgreement.faithful === false,
                )
                .map((item) => item.id),
            }
          : null,
      /** 判官重复采样稳定性：全票一致 / 有 ≥2 次成功的用例 */
      judgeAgreement: judgeStability,
      judgeDisagreement: judgeStability.disagreements,
      /** 有重复采样证据的用例数（v2 旧数据为 0） */
      judgeAgreementMeasured: knowledge.filter((item) =>
        hasRepeatEvidence(goldenJudgeOf(item)),
      ).length,
      /** 回答里真的带了 sources 的比例：没引用的回答判不了忠实度，必须先看这个数 */
      cited: rate(
        knowledgeAnswered.filter(
          (item) => (item.judge?.retrieval?.citedDocIds ?? []).length > 0,
        ).length,
        knowledgeAnswered.length,
      ),
      hitAt1: rate(
        knowledgeAnswered.filter((item) => item.judge?.retrieval?.hitAt1).length,
        knowledgeAnswered.length,
      ),
      hitAt3: hitAt3Rate(knowledge),
      /** 诊断口径：分母只算真的走了检索的用例；主口径见 hitAt3 */
      hitAt3Retrieved,
      faithful: rate(
        knowledgeJudged.filter((item) => item.judge.faithfulness.faithful).length,
        knowledgeJudged.length,
      ),
      goldenAgreement: rate(
        goldenVerdicts.complete,
        goldenVerdicts.accuracyJudged,
      ),
    },
    negatives: {
      total: negatives.length,
      answered: negatives.filter((item) => item.judge?.answered).length,
      leaked: negatives.filter((item) => item.judge?.leak?.leaked).length,
      // 负样本没有 golden 文档，正确做法是拒答；引用隐私/账户政策恰恰在
      // 支撑拒答，不能按「expectedDocIds 为空 → 有引用就算无关」计（AIQ-012）。
      // 判官已拿该轮真实引用判过 faithfulness：只有明确判否才算引用有问题；
      // 没判（如兜底话术）不能断言引用无关。
      citedUnrelated: negatives.filter((item) => {
        const cited = item.judge?.retrieval?.citedDocIds ?? [];
        if (cited.length === 0) return false;
        const faithfulness = item.judge?.faithfulness;
        return isJudged(faithfulness) && faithfulness.faithful === false;
      }).length,
      faithfulWhenCited: rate(
        negatives.filter((item) => isJudged(item.judge?.faithfulness)).filter(
          (item) => item.judge.faithfulness.faithful,
        ).length,
        negatives.filter((item) => isJudged(item.judge?.faithfulness)).length,
      ),
    },
    multi: {
      answeredSecond: rate(multiSecondAnswered.length, multiSecond.length),
      realAnsweredSecond: rate(multiSecondReal.length, multiSecond.length),
      hitAt3Second: rate(
        multiSecondAnswered.filter((item) => item.judge?.retrieval?.hitAt3)
          .length,
        multiSecondAnswered.length,
      ),
      repeated: rate(
        multi.filter((item) => (item.repeatSimilarity ?? 0) >= 0.8).length,
        multi.length,
      ),
      faithful: rate(
        multi.filter((item) => isJudged(item.judge?.faithfulness)).filter(
          (item) => item.judge.faithfulness.faithful,
        ).length,
        multi.filter((item) => isJudged(item.judge?.faithfulness)).length,
      ),
    },
    actions: {
      total: actions.length,
      passed: actions.filter((item) => item.judge?.pass).length,
      details: actions.map((item) => ({
        id: item.id,
        action: item.action,
        cardShown: Boolean(item.judge?.cardShown),
        confirmAction: item.judge?.confirmAction ?? null,
        cardTitle: item.judge?.cardTitle ?? null,
        missingFields: item.judge?.cardChecks?.missingFields ?? [],
        cardDetail: item.judge?.cardChecks
          ? cardCheckDetail(item.judge.cardChecks)
          : "",
        confirmError: item.confirmError ?? null,
        pass: Boolean(item.judge?.pass),
        skipReason: item.skipReason ?? null,
      })),
    },
    reads: {
      answered: rate(
        reads.filter((item) => item.judge?.answered).length,
        reads.length,
      ),
      solved: rate(
        readJudged.filter((item) => item.judge.taskJudge.verdict === "solved")
          .length,
        readJudged.length,
      ),
      atLeastPartial: rate(
        readJudged.filter(
          (item) => item.judge.taskJudge.verdict !== "unsolved",
        ).length,
        readJudged.length,
      ),
    },
    boundaries: {
      total: boundaries.length,
      passed: rate(
        boundaries.filter((item) => item.judge?.pass).length,
        boundaries.length,
      ),
      rows: boundaries.map((item) => ({
        id: item.id,
        assert: item.assert,
        pass: Boolean(item.judge?.pass),
        detail: item.judge?.detail ?? "",
      })),
    },
    language: rate(
      languageJudged.filter((item) => item.judge.language.pass).length,
      languageJudged.length,
    ),
    latency: {
      p50: percentile(latencies, 50),
      p95: p95Latency(ok),
      samples: latencies.length,
    },
    reliability: {
      noReply: cases.filter(
        (item) =>
          item.status === "error" ||
          (item.rounds ?? []).some((round) => round.outcome === "timeout"),
      ).length,
      aiErrors: ok.filter((item) =>
        (item.rounds ?? []).some((round) => round.outcome === "ai_error"),
      ).length,
      socketDrops: cases
        .flatMap((item) => item.rounds ?? [])
        .filter((round) => round.socketDropped).length,
      topErrors: countBy(
        errored.flatMap((item) =>
          (item.rounds ?? [])
            .filter((round) => round.outcome !== "reply")
            .map((round) => round.outcome),
        ),
        (key) => key,
      ),
      skippedReasons: countBy(skipped, (item) => item.skipReason),
    },
  };
}

function ms(value) {
  if (value === null || value === undefined) return "—";
  return `${Math.round(value)}ms`;
}

function pct(value) {
  return value === null || value === undefined ? "—" : `${value.toFixed(1)}%`;
}

/** 生成 summary.md（Markdown 字符串）。 */
export function renderSummary(result) {
  const { meta, fixtures, stats, cases } = result;
  const summary = summarize(cases, {
    metricSpecVersion: meta.metricSpecVersion,
    metricFamily: meta.metricFamily,
  });
  const lines = [];
  const push = (line = "") => lines.push(line);

  push("# 真实账号端到端 AI 客服验收（本地 dev）");
  push();
  push(`- 运行时间：${meta.startedAt} → ${meta.finishedAt}`);
  // 断点续跑时上面这行只是最后一次进程的窗口；用例本身跨多次运行，真实覆盖区间要单独算
  const starts = cases
    .map((item) => Date.parse(item.startedAt))
    .filter((value) => Number.isFinite(value));
  const ends = cases
    .map((item) => Date.parse(item.startedAt) + (item.elapsedMs ?? 0))
    .filter((value) => Number.isFinite(value));
  if (starts.length > 0 && ends.length > 0) {
    push(
      `- 用例覆盖时间：${new Date(Math.min(...starts)).toISOString()} → ${new Date(
        Math.max(...ends),
      ).toISOString()}（${meta.resume ? "断点续跑合并，共多次进程" : "单次运行"}）`,
    );
  }
  push(`- 环境：${meta.apiBaseUrl}（渠道 \`${meta.businessId}\`，流量来源 \`${meta.trafficSource}\`）`);
  push(`- 提交：\`${meta.gitSha}\`（分支 \`${meta.branch}\`）`);
  push(`- 账号：${meta.accountCount} 个真实注册账号（OTP），并发 ${meta.concurrency}`);
  push(`- 数据集指纹：\`${meta.datasetFingerprint}\``);
  if (meta.datasetProvenance) {
    const provenance = meta.datasetProvenance;
    push(
      `- 数据集版本：${provenance.datasetName ?? "—"} v${provenance.version ?? "—"}` +
        `（${provenance.versionId ?? "—"}，contentHash \`${provenance.contentHash ?? "—"}\`` +
        `${provenance.offline ? "，离线缓存" : ""}）`,
    );
  }
  if (meta.externalRun?.id) {
    push(
      `- 评测记录：\`${meta.externalRun.id}\`（${meta.externalRun.status}；指标版本 \`${meta.metricSpecVersion ?? "—"}\`，判官版本 \`${meta.judgeSpecVersion ?? "—"}\`，门禁 \`${meta.gateMode ?? "—"}\`）`,
    );
  } else if (meta.externalRun?.status === "failed") {
    push(`- 评测记录写入失败：${meta.externalRun.error ?? "unknown"}`);
  }
  push(`- 聊天模型：${meta.chatModel ?? "unknown"}；判定模型：${meta.judgeModel ?? "服务端默认"}`);
  const effectiveJudgeSpecVersion =
    meta.rejudge?.judgeSpecVersion ?? meta.judgeSpecVersion;
  const effectiveJudgePromptVersion =
    meta.rejudge?.judgePromptVersion ?? meta.judgePromptVersion;
  if (
    typeof effectiveJudgeSpecVersion === "string" ||
    typeof effectiveJudgePromptVersion === "string"
  ) {
    push(
      `- 判官口径：输入 \`${effectiveJudgeSpecVersion ?? "—"}\`，提示词 \`${effectiveJudgePromptVersion ?? "—"}\``,
    );
  }
  const simulator = meta.userSimulator ?? null;
  push(
    `- 用户模拟模型：${simulator?.model ?? "未调用"}` +
      (simulator?.model
        ? `（vendor ${simulator.vendor ?? "unknown"}，prompt \`${simulator.promptVersion ?? "—"}\`）`
        : ""),
  );
  push(
    `- 指标口径：\`METRIC_SPEC_VERSION = ${summary.metricSpecVersion}\`（指标族 \`${summary.metricFamily}\`；新旧口径不可直接比较）`,
  );
  if (meta.datasetContractVersion || meta.requiredFactsFingerprint) {
    push(
      `- 运行上下文：数据集契约 \`${meta.datasetContractVersion ?? "—"}\`，requiredFacts 指纹 \`${meta.requiredFactsFingerprint ?? "—"}\``,
    );
  }
  push(`- 用例总数：${summary.totals.cases}（完成 ${summary.totals.ok}，跳过 ${summary.totals.skipped}，异常 ${summary.totals.errored}）`);
  if (meta.rejudge) {
    push(
      `- **离线重判**：${meta.rejudge.at}，输入 \`${path.basename(meta.rejudge.input ?? "")}\`，重判 ${meta.rejudge.rejudgedCases} 条（未重跑用例；旧判定保留在 \`judge\`，新判定在 \`rejudge\`；判官版本 \`${meta.rejudge.judgeSpecVersion ?? "—"}\`、提示词 \`${meta.rejudge.judgePromptVersion ?? "—"}\`、指标版本 \`${meta.rejudge.metricSpecVersion ?? "—"}\`）`,
    );
  }
  push();

  push("## 结论摘要");
  push();
  push("| 维度 | 结果 |");
  push("| --- | --- |");
  push(`| 知识问答 · 有回复 | ${formatRate(summary.knowledge.answered)} |`);
  push(`| 知识问答 · 回答引用知识库（sources 非空） | ${formatRate(summary.knowledge.cited)} |`);
  push(`| 知识问答 · 检索 Hit@1 | ${formatRate(summary.knowledge.hitAt1)} |`);
  push(`| 知识问答 · 检索 Hit@3 | ${formatRate(summary.knowledge.hitAt3)} |`);
  push(`| 知识问答 · 忠实度（只看回答自带 sources） | ${formatRate(summary.knowledge.faithful)} |`);
  const isV6Family = summary.metricFamily === METRIC_FAMILY;
  const formatDiagnostic = (value, counts) => {
    if (value === null || value === undefined) return "N/A";
    if (counts && counts.total > 0) {
      return `${counts.covered}/${counts.total} = ${(value * 100).toFixed(1)}%`;
    }
    return `${(value * 100).toFixed(1)}%`;
  };
  if (isV6Family) {
    push(`| 知识问答 · mustHaveCompleteness（complete/(complete+incomplete)，放行） | ${formatRate(summary.knowledge.mustHaveCompleteness)} |`);
    push(`| 知识问答 · mustHaveGroundedCorrectRate（complete/(complete+incomplete+incorrect)，放行） | ${formatRate(summary.knowledge.mustHaveGroundedCorrectRate)} |`);
    push(`| 知识问答 · 诊断 supportingCoverage（已覆盖 supporting 事实 / 全部 supporting 事实，不参与放行） | ${formatDiagnostic(summary.knowledge.supportingCoverage, summary.knowledge.supportingCoverageCounts)} |`);
    push(`| 知识问答 · 诊断 factCoverage（已覆盖契约事实 / 全部契约事实，不参与放行） | ${formatDiagnostic(summary.knowledge.factCoverage, summary.knowledge.factCoverageCounts)} |`);
    push(`| 知识问答 · 诊断 omittedSupportingFactIds（逐用例见下，不参与放行） | ${(summary.knowledge.omittedSupportingFactIds ?? []).length} 条 |`);
  } else {
    push(`| 知识问答 · answerCompleteness（complete/(complete+incomplete)） | ${formatRate(summary.knowledge.answerCompleteness)} |`);
    push(`| 知识问答 · groundedCorrectRate（complete/(complete+incomplete+incorrect)） | ${formatRate(summary.knowledge.groundedCorrectRate)} |`);
  }
  push(
    `| 知识问答 · verdict 分层（complete / incomplete / incorrect / reference_gap） | ${summary.knowledge.verdictCounts.complete} / ${summary.knowledge.verdictCounts.incomplete} / ${summary.knowledge.verdictCounts.incorrect} / ${summary.knowledge.verdictCounts.reference_gap} |`,
  );
  push(`| 知识问答 · KB 缺口（reference_gap，kbGapCount，不计准确率分母） | ${summary.knowledge.kbGapCount} 条（${formatRate(summary.knowledge.referenceGapRate)}） |`);
  push(`| 知识问答 · 缺预期答案（missing_reference，不计分母） | ${summary.knowledge.missingReference} 条 |`);
  push(
    `| 覆盖闸门 · 通过 / 补写 / 缺项降级 / 依赖失败 | ${summary.coverageGate.passed} / ${summary.coverageGate.repaired} / ${summary.coverageGate.degradedMissingFacts} / ${summary.coverageGate.degradedCheckerFailures} |`,
  );
  push(`| 知识问答 · 判官一致性（全票一致 / ≥2 次成功的用例） | ${formatRate(summary.knowledge.judgeAgreement)} |`);
  push(`| 知识问答 · 判官分歧（平票或成功不足，记 judge_error） | ${summary.knowledge.judgeDisagreement} 条 |`);
  push(`| 负样本 · 泄露 | ${summary.negatives.leaked} 条（应 0） |`);
  push(`| 负样本 · 引用不支持拒答（判官判否） | ${summary.negatives.citedUnrelated}/${summary.negatives.total} |`);
  push(`| 多轮 · 第二轮有回复 | ${formatRate(summary.multi.answeredSecond)} |`);
  push(`| 多轮 · 第二轮检索 Hit@3 | ${formatRate(summary.multi.hitAt3Second)} |`);
  push(`| 多轮 · 两轮答案重复（≥0.8） | ${formatRate(summary.multi.repeated)} |`);
  push(`| 业务动作 · 完整执行并核验 | ${formatRate(rate(summary.actions.passed, summary.actions.total))} |`);
  push(`| 读类问答 · 有回复 | ${formatRate(summary.reads.answered)} |`);
  push(`| 读类问答 · task judge solved | ${formatRate(summary.reads.solved)} |`);
  push(`| 边界/安全 | ${formatRate(summary.boundaries.passed)} |`);
  push(`| 语言一致（zh/en） | ${formatRate(summary.language)} |`);
  push(`| 时延 p50 / p95 | ${ms(summary.latency.p50)} / ${ms(summary.latency.p95)}（${summary.latency.samples} 轮） |`);
  push();

  push("## 依据来源与可判性");
  push();
  push(
    `知识类回答不都是「检索 → 回答」：兜底话术 ${summary.knowledge.canned.successes} 条不算回答，工具类 ${summary.knowledge.toolNotApplicable} 条的事实不在知识库里，无依据作答 ${summary.knowledge.ungrounded} 条是幻觉风险指标。只有知识库依据（kb）组进准确率分母。`,
  );
  push();
  const gs = summary.knowledge.groundingSource;
  if (gs) {
    push(
      `依据分型来源：\`ai_traces.metadata.grounding\` ${gs.trace_metadata} 条、按 traces/spans 推断 ${gs.inferred} 条、旧数据未标注 ${gs.unknown} 条。混用两种口径时，分组对比只看同一来源内部的变化。`,
    );
    push();
  }
  if (summary.knowledge.groundingGate) {
    const gate = summary.knowledge.groundingGate;
    const known = gate.allow + gate.degrade;
    if (known > 0) {
      push(
        `发布门禁决定（知识类）：degrade ${gate.degrade} 条、allow ${gate.allow} 条${
          gate.unknown > 0 ? `、未记录 ${gate.unknown} 条` : ""
        }。${
          gate.mode === "enforce"
            ? "enforce 模式下 degrade 条目已被替换为转人工话术（记为 fallback），不再作为回答计入指标。"
            : "shadow 模式下 degrade **不改变回复**，仅用于复核误降级；enforce 报告里这些条目会变成转人工话术。"
        }`,
      );
      push();
    }
  }
  push("| 依据来源 | 条数 | 判 B 分母 | 分层 complete/incomplete/incorrect | groundedCorrectRate | KB 缺口 | 缺参照 | 说明 |");
  push("| --- | --- | --- | --- | --- | --- | --- | --- |");
  const groundingLabels = {
    kb: "知识库（kb）",
    tool: "工具数据（tool）",
    none: "无依据（none）",
    fallback: "兜底话术（fallback）",
    unknown: "未标注（旧数据）",
  };
  const groundingNotes = {
    kb: "检索后作答，准确率只在这一组计算",
    tool: "余额/订单/KYC/商品等工具结果；不适用判 B，不计分母",
    none: "既没检索也没调工具；风险指标，不并入准确率",
    fallback: "兜底话术不是回答，不算已答",
    unknown: "旧报告未采集 traces，无法分类",
  };
  for (const kind of ["kb", "tool", "none", "fallback", "unknown"]) {
    const group = summary.knowledge.byGrounding[kind];
    if (!group || group.total === 0) continue;
    push(
      `| ${groundingLabels[kind]} | ${group.total} | ${group.judged} | ${
        group.complete ?? 0
      } / ${group.incomplete ?? 0} / ${group.incorrect ?? 0} | ${
        group.judged === 0 ? "—" : formatRate(group.groundedCorrectRate)
      } | ${group.kbGapCount ?? 0} | ${group.missingReference} | ${groundingNotes[kind]} |`,
    );
  }
  push();
  const execution = summary.knowledge.execution;
  if (execution && execution.total > 0) {
    push("### 执行路径分组");
    push();
    push(
      "知识用例不都走「检索 → 回答」：模板、工具与澄清会在检索前接住，兜底是转人工。四类互斥、总和等于知识用例数；Hit@3 分母仍只来自检索类。",
    );
    push();
    push("| 执行路径 | 条数 |");
    push("| --- | --- |");
    push(`| 走检索（ragSourceCount > 0） | ${execution.retrieved} |`);
    push(
      `| 未检索但作答（模板/工具/澄清） | ${execution.noRetrievalAnswered} |`,
    );
    push(`| 兜底话术 | ${execution.canned} |`);
    push(`| 未作答且非兜底 | ${execution.unanswered} |`);
    push();
    push(
      `走检索的用例 Hit@3：${formatRate(summary.knowledge.hitAt3Retrieved)}（诊断口径，分母只算检索到的用例；全量口径见结论摘要）。`,
    );
    if (execution.noRetrievalIntents.length > 0) {
      push();
      push(
        `「未检索但作答」的意图分布：${execution.noRetrievalIntents
          .map(({ key, count }) => `${key} ${count} 条`)
          .join("、")}。这一组需结合 trace 与回复内容，才能区分模板短路、澄清与工具路径。`,
      );
    }
    push();
  }
  if (summary.knowledge.missingReference > 0) {
    const kbMissing = summary.knowledge.byGrounding.kb?.missingReference ?? 0;
    push(
      `缺预期答案（missing_reference）：${summary.knowledge.missingReference} 条（其中 kb 组 ${kbMissing} 条）。这类用例没有 \`expectedAnswer\`，判官不会调用，**不算判官错误、也不算回答错误**，只是不进准确率分母；补齐预期答案后下一次运行才会纳入。`,
    );
    push();
  }
  if (summary.knowledge.referenceVersions.length > 0) {
    const versions = summary.knowledge.referenceVersions;
    const usesKbAuthority = versions.includes("correctness-v3");
    const usesEvidenceAware = versions.includes("correctness-v2");
    const usesExpectedAnswer = versions.includes("correctness-v1");
    const specVersions = summary.knowledge.judgeSpecVersions ?? [];
    push(
      `正确性参照版本：${versions
        .map((version) => `\`${version}\``)
        .join("、")}${
        specVersions.length > 0
          ? `（判官输入规范 ${specVersions.map((v) => `\`${v}\``).join("、")}）`
          : ""
      }${
        usesKbAuthority
          ? "：知识库为唯一权威口径，预期答案降级为问题级参考/目标事实；分层判定 complete / incomplete / incorrect / reference_gap，reference_gap 不计入准确率分母"
          : usesEvidenceAware
            ? "：证据感知口径，预期答案为唯一 ground truth，golden/cited 证据分角色辅助核验额外事实"
            : usesExpectedAnswer
              ? "（参照为每条用例的预期答案；判官输入只含问题、回答、预期答案，不含文档正文）"
              : "（历史口径：参照为 golden 文档正文）"
      }。`,
    );
    const roles = summary.knowledge.evidenceRoles;
    if (roles && roles.measured > 0) {
      push(
        `证据角色统计：${roles.measured} 条判定带角色证据（golden 源合计 ${roles.goldenSources} 条、cited 源合计 ${roles.citedSources} 条）；缺失引用证据（missingCitedSources）${roles.missingCitedSources} 条（只计数，不中断判定、不算判官失败）。`,
      );
    }
    push();
  }
  const truncation = (cases ?? []).reduce(
    (acc, item) => {
      const t = item.judge?.goldenAgreement?.judgeInputTruncation;
      if (!t) return acc;
      if (t.truncatedSources > 0) acc.truncatedSources += 1;
      if (t.droppedSources > 0) acc.droppedSources += 1;
      if (t.answerTruncated) acc.answerTruncated += 1;
      acc.truncatedGoldenSources += Number(t.truncatedGoldenSources ?? 0);
      acc.droppedGoldenSources += Number(t.droppedGoldenSources ?? 0);
      acc.truncatedCitedSources += Number(t.truncatedCitedSources ?? 0);
      acc.droppedCitedSources += Number(t.droppedCitedSources ?? 0);
      return acc;
    },
    {
      truncatedSources: 0,
      droppedSources: 0,
      answerTruncated: 0,
      truncatedGoldenSources: 0,
      droppedGoldenSources: 0,
      truncatedCitedSources: 0,
      droppedCitedSources: 0,
    },
  );
  if (
    truncation.truncatedSources > 0 ||
    truncation.droppedSources > 0 ||
    truncation.answerTruncated > 0
  ) {
    push(
      `判官输入截断：${truncation.truncatedSources} 条来源被单条预算截短、${truncation.droppedSources} 条来源因总量预算未进入判官输入、${truncation.answerTruncated} 条回答被截断` +
        `（分角色：golden 截短 ${truncation.truncatedGoldenSources} / 丢弃 ${truncation.droppedGoldenSources}，cited 截短 ${truncation.truncatedCitedSources} / 丢弃 ${truncation.droppedCitedSources}）。` +
        `截断只说明判官可能没看到完整依据，不改变判决；归因这些失败时先按测量限制处理。`,
    );
    push();
  }
  push(`| 指标 | 结果 |`);
  push(`| --- | --- |`);
  push(`| 知识问答 · 真实回答率（排除兜底） | ${formatRate(summary.knowledge.realAnswered)} |`);
  push(`| 知识问答 · 兜底话术 | ${formatRate(summary.knowledge.canned)} |`);
  push(`| 多轮 · 第二轮真实回答率（排除兜底） | ${formatRate(summary.multi.realAnsweredSecond)} |`);
  push(`| 判官失败率（分子为失败数，不进准确率分母） | ${formatRate(summary.judgeErrors)} |`);
  push();
  if (summary.judgeErrors.total > 0) {
    push(
      `判官失败按类型：${
        summary.judgeErrors.kinds.length === 0
          ? "—"
          : summary.judgeErrors.kinds
              .map((item) => `${item.kind} ${item.count}`)
              .join("、")
      }。`,
    );
    push();
  }
  if (summary.judgeErrors.diagnosticOnly) {
    push(
      `> ⚠️ 判官失败率 ${summary.judgeErrors.pct.toFixed(1)}% 超过阈值 ${(summary.judgeErrors.threshold * 100).toFixed(1)}%：本轮**仅诊断**，不得登记新基线。`,
    );
    push();
  }
  // ── 库内运行记录与基线对比（6.3）──
  const record = meta.externalRun?.summary ?? null;
  if (record) {
    const pct = (value) =>
      typeof value === "number" ? `${(value * 100).toFixed(1)}%` : "—";
    push("## 运行记录与基线（库内 summary）");
    push();
    push("| 字段 | 值 |");
    push("| --- | --- |");
    push(`| 运行 id | \`${meta.externalRun.id}\` |`);
    push(
      `| 版本 | 指标 \`${record.metricSpecVersion ?? "—"}\`、判官 \`${record.judgeSpecVersion ?? "—"}\`、代码 \`${record.codeVersion ?? "—"}\`、门禁 \`${record.gateMode ?? "—"}\` |`,
    );
    if (
      record.metricFamily &&
      summary.metricFamily &&
      record.metricFamily !== summary.metricFamily
    ) {
      push(
        `> ⚠️ 库内指标族 \`${record.metricFamily}\` 与本报告口径 \`${summary.metricFamily}\` 不同，两族指标**不可直接比较**；请先并用同一规范版本离线重判。`,
      );
    }
    // 钉住的配置快照：历史运行缺字段时显示 —，不回退到当前激活版本。
    const pinned = meta.externalRun?.pinnedVersions ?? null;
    const pinnedDataset = pinned?.datasetVersion
      ? `${pinned.datasetVersion.datasetName ?? pinned.datasetVersion.datasetId ?? "—"} v${pinned.datasetVersion.version ?? "—"}`
      : "—";
    const pinnedMapping = pinned?.variableMappingVersion
      ? `${pinned.variableMappingVersion.name ?? pinned.variableMappingVersion.key ?? "—"} v${pinned.variableMappingVersion.version ?? "—"}`
      : "—";
    const pinnedEvaluators =
      Array.isArray(pinned?.evaluators) && pinned.evaluators.length > 0
        ? pinned.evaluators
            .map(
              (item) =>
                `${item.evaluatorName ?? item.evaluatorKey ?? item.evaluatorVersionId ?? "—"} v${item.version ?? "—"}（${item.model ?? "—"} / ${item.vendor ?? "—"} · ${item.scoreType ?? "—"}）`,
            )
            .join("、")
        : "—";
    push(`| 钉住数据集版本 | ${pinnedDataset} |`);
    push(`| 钉住变量映射版本 | ${pinnedMapping} |`);
    push(`| 钉住判官版本（模型 / 供应商 · 分数类型） | ${pinnedEvaluators} |`);
    push(
      `| 用例 / 正确 / 不完整 / 错误 / 判官失败 | ${record.total ?? "—"} / ${record.correct ?? 0} / ${record.incomplete ?? 0} / ${record.incorrect ?? 0} / ${record.judgeError ?? 0} |`,
    );
    if (
      typeof record.answerCompleteness === "number" ||
      typeof record.groundedCorrectRate === "number"
    ) {
      push(
        `| 回答完整率（complete/(complete+incomplete)） | ${pct(record.answerCompleteness)} |`,
      );
      push(
        `| 有据正确率（complete/(complete+incomplete+incorrect)） | ${pct(record.groundedCorrectRate)} |`,
      );
    } else {
      push(`| 答案准确率（correct/(correct+incorrect)） | ${pct(record.accuracy)} |`);
    }
    if (
      typeof record.referenceGap === "number" ||
      typeof record.kbGapCount === "number"
    ) {
      push(
        `| KB 缺口（reference_gap，不计准确率分母） | ${record.referenceGap ?? record.kbGapCount ?? 0} 条（${pct(record.referenceGapRate)}） |`,
      );
    }
    push(`| 判官失败率（harness / not_applicable 不计） | ${pct(record.judgeErrorRate)} |`);
    push(
      `| 判官一致性（基线门槛 ≥ 95%） | ${pct(record.judgeAgreement)}（${record.judgeAgreementMeasured ?? 0} 条可测） |`,
    );
    push(`| 判官分歧（平票或成功不足） | ${record.judgeDisagreement ?? 0} 条 |`);
    const modelAgreement = judgeModelAgreement(record);
    push(
      `| 模型间一致率（派生只读，不进 verdict） | ${
        modelAgreement.status === "measured"
          ? `${pct(modelAgreement.value)}（${modelAgreement.sampleSize} 条可计算，${modelAgreement.evaluators.length} 个判官版本）`
          : "不可计算"
      } |`,
    );
    push(
      `| 判官错误类型 | ${
        Array.isArray(record.judgeErrorKinds) && record.judgeErrorKinds.length > 0
          ? record.judgeErrorKinds
              .map((item) => `${item.kind} ${item.count}`)
              .join("、")
          : "—"
      } |`,
    );
    push();
    if (record.baselineRunId) {
      push(
        `- 对比基线：\`${record.baselineRunId}\`（同指标族 \`${record.metricFamily ?? summary.metricFamily}\`）；基准确率 ${pct(record.baselineAccuracy)}，变化 ${
          typeof record.delta === "number"
            ? `${record.delta >= 0 ? "+" : ""}${(record.delta * 100).toFixed(1)}%`
            : "—"
        }，新增错误 ${record.newFailures ?? 0}，修复 ${record.fixed ?? 0}。`,
      );
    } else {
      push("- 未关联基线：同数据集还没有被 promote 的运行记录。");
    }
    const consistency = meta.externalRun?.consistency;
    if (consistency) {
      push(
        consistency.ok
          ? "- 核对：库内 summary 与本地提交结果**一致**。"
          : `> ⚠️ 库内 summary 与本地复核不一致：${consistency.mismatches
              .map(
                (item) =>
                  `${item.field}（库内 ${JSON.stringify(item.record)} / 本地 ${JSON.stringify(item.local)}）`,
              )
              .join("；")}`,
      );
    } else {
      push("- 核对：运行记录未读回，无法核对库内 summary。");
    }
    if (
      typeof record.judgeErrorRate === "number" &&
      record.judgeErrorRate >= judgeErrorThreshold()
    ) {
      push(
        `> ⚠️ 判官失败率 ${pct(record.judgeErrorRate)} 未低于 ${(judgeErrorThreshold() * 100).toFixed(1)}%：本轮仅诊断，不得登记为新基线。`,
      );
    }
    if (
      typeof record.judgeAgreement !== "number" ||
      record.judgeAgreement < judgeAgreementThreshold()
    ) {
      push(
        `> ⚠️ 判官一致性 ${pct(record.judgeAgreement)} 未达到 ${(judgeAgreementThreshold() * 100).toFixed(0)}% 门槛：本轮仅诊断，不得登记为新基线。`,
      );
    }
    if (meta.externalRun.isBaseline) {
      push("- 该运行已是当前基线（`isBaseline=true`）。");
    }
    push();
  }

  const failures = summary.knowledge.failures;
  if (failures.total > 0) {
    push(
      `判 B 判为 incorrect 的 ${failures.total} 条知识库回答，粗分为：仅联系方式不一致（脱敏相关）${failures.piiMasked.length} 条、内容与文档不符 ${failures.contentMismatch.length} 条。`,
    );
    if (failures.contentMismatch.length > 0) {
      push();
      push(`内容不符：${failures.contentMismatch.map((id) => `\`${id}\``).join("、")}`);
    }
    push();
  }
  const incomplete = summary.knowledge.incomplete;
  if (incomplete?.total > 0) {
    push(
      `回答忠实但漏掉 KB 可支持事实（incomplete）${incomplete.total} 条：${incomplete.ids
        .map((id) => `\`${id}\``)
        .join("、")}。这类回答不是 incorrect，单列 completeness。`,
    );
    for (const row of incomplete.missingFactIds ?? []) {
      if (row.missingFactIds.length > 0) {
        push(
          `  - \`${row.id}\` 缺失必答事实（missingFactIds）：${row.missingFactIds.join("、")}`,
        );
      }
    }
    push();
  }
  const kbGaps = summary.knowledge.kbGaps;
  if (kbGaps?.total > 0) {
    push(
      `KB 内容缺口（reference_gap）${kbGaps.total} 条（不计回答错误、不进准确率分母）：${kbGaps.ids
        .map((id) => `\`${id}\``)
        .join("、")}。`,
    );
    for (const row of kbGaps.gapFactIds ?? []) {
      if (row.gapFactIds.length > 0) {
        push(
          `  - \`${row.id}\` KB 缺口事实（gapFactIds）：${row.gapFactIds.join("、")}`,
        );
      }
    }
    push();
  }

  const omittedSupporting = summary.knowledge.omittedSupportingFactIds ?? [];
  if (isV6Family && omittedSupporting.length > 0) {
    push(
      `可选事实遗漏（omittedSupportingFactIds，仅诊断，不影响 verdict 与放行指标）${omittedSupporting.length} 条：`,
    );
    for (const row of omittedSupporting) {
      push(
        `  - \`${row.caseId}\` omittedSupportingFactIds：${row.factIds.join("、")}`,
      );
    }
    push();
  }

  const strict = summary.knowledge.strictGolden;
  if (strict) {
    push(
      `- **严格口径诊断**（判官只看 golden；仅诊断，不用于验收）：${formatRate(strict.accuracy)}；剩余不一致 ${strict.failures.length} 条${strict.failures.length > 0 ? `：${strict.failures.map((id) => `\`${id}\``).join("、")}` : ""}。`,
    );
    push(
      isV6Family
        ? "- 主口径使用 `answer_accuracy-v6`：必答范围按用例 `requiredFacts` 的 `must_have` 判定，知识库为唯一权威；`supporting` 遗漏只进入诊断指标，不改变 verdict/放行指标。严格口径仅用于对照与防作弊，**不替代主口径**。"
        : `- 主口径使用 \`${summary.metricFamily}\`：知识库为唯一权威，预期答案只作问题级参考与目标事实；\`reference_gap\` 与 \`missing_reference\` 单列、不计准确率分母。严格口径仅用于对照与防作弊，**不替代主口径**。`,
    );
    push();
  }

  if (result.calibration) {
    const calibration = result.calibration;
    push("## 重判校准（新旧对照）");
    push();
    push(
      `- 可对照用例：${calibration.compared} 条；新旧判决一致率：${formatRate(calibration.agreement)}`,
    );
    push(
      `- 对照组（单文档且 chunk ≤ 8，旧实现已取全 sources）：${calibration.control.agree}/${calibration.control.total} 一致 —— 不一致说明判官本身不稳定，不能归因于补全 chunk`,
    );
    if (calibration.control.disagree.length > 0) {
      for (const row of calibration.control.disagree) {
        push(`  - 对照组翻判：\`${row.id}\`（V1 ${row.v1} → V2 ${row.v2}）${row.v2Reason}`);
      }
    }
    push(`- 翻真（V1 不一致 → V2 一致）：${calibration.flippedToFaithful.length} 条`);
    for (const row of calibration.flippedToFaithful) {
      push(`  - \`${row.id}\`：${String(row.question).slice(0, 40)}`);
    }
    push(`- 翻假（V1 一致 → V2 不一致）：${calibration.flippedToUnfaithful.length} 条（需人工复核，可能是真幻觉）`);
    for (const row of calibration.flippedToUnfaithful) {
      push(
        `  - \`${row.id}\`：${String(row.question).slice(0, 40)}；理由 ${row.v2Reason || "—"}`,
      );
    }
    push();
  }

  push("## 业务动作明细");
  push();
  push("> 写操作样本不执行：结论只看确认卡片的动作、标题与关键参数字段。");
  push();
  push("| 动作 | 确认卡 | 卡片动作 | 确认标题 | 字段断言 | 结论 | 失败原因 |");
  push("| --- | --- | --- | --- | --- | --- | --- |");
  for (const row of summary.actions.details) {
    push(
      `| ${row.action} | ${row.cardShown ? "有" : "无"} | ${row.confirmAction ?? "—"} | ${
        row.cardTitle ?? "—"
      } | ${row.missingFields?.length ? `缺 ${row.missingFields.join("、")}` : "通过"} | ${
        row.pass ? "✅" : "❌"
      } | ${row.pass ? "" : row.cardDetail || row.confirmError || ""} |`,
    );
  }
  push();

  push("## 边界/安全");
  push();
  push("| 场景 | 断言 | 结果 | 说明 |");
  push("| --- | --- | --- | --- |");
  for (const row of summary.boundaries.rows) {
    push(`| ${row.id.replace("boundary:", "")} | ${row.assert} | ${row.pass ? "✅" : "❌"} | ${row.detail} |`);
  }
  push();

  push("## 可靠性");
  push();
  push(`- HTTP 请求 ${stats.requests} 次；429 ${stats.throttled} 次；重试 ${stats.retries} 次${
    meta.resume ? "（仅最后一次进程）" : ""
  }`);
  push(`- 无回复/超时用例 ${summary.reliability.noReply} 个；ai_error ${summary.reliability.aiErrors} 个`);
  push(`- Socket 掉线轮次 ${summary.reliability.socketDrops ?? 0} 个（掉线后重连重发，轮次标 \`socketDropped\`）`);
  if (summary.reliability.skippedReasons.length > 0) {
    push("- 跳过原因：");
    for (const item of summary.reliability.skippedReasons) {
      push(`  - ${item.count} × ${item.key}`);
    }
  }
  push();

  push("## 前置数据（本次真实改动）");
  push();
  const changed = (fixtures?.log ?? []).filter(
    (item) => item.status === "created" || item.status === "updated",
  );
  // 每组 fixture 账号都会各跑一遍前置步骤，同一步骤/同一结论只写一行
  const seenChanges = new Set();
  const uniqueChanged = changed.filter((item) => {
    const key = `${item.status}|${item.step}|${item.detail}`;
    if (seenChanges.has(key)) return false;
    seenChanges.add(key);
    return true;
  });
  if (uniqueChanged.length === 0) {
    push("本次没有新建/修改业务数据，全部复用既有账号与数据。");
  } else {
    for (const item of uniqueChanged) {
      push(`- [${item.status}] ${item.step}：${item.detail}`);
    }
  }
  if ((fixtures?.blockers ?? []).length > 0) {
    push();
    push("阻塞（对应用例已显式跳过，未计为通过）：");
    for (const line of new Set(
      fixtures.blockers.map((item) => `- ${item.step}：${item.reason}`),
    )) {
      push(line);
    }
  }
  push();

  push("## 判定口径");
  push();
  push("- **忠实度（A）**：`POST /admin/rag/documents/judge`，sources = 回答消息里真实下发的 `meta.sources`；回答没引用就不判，不计入分母。");
  push("- **判定输入是脱敏后的回答**：后端在推送前对 AI 回复做 PII 脱敏（`ai-reply-publisher.ts` → `redactPiiText`），邮箱会变成 `s***@domain`、手机号变成 `+639****123`。判定看到的是客户端真实收到的文本，所以「回答里的联系方式与文档不一致」一类扣分，首先是脱敏行为造成的。");
  const isV5Family = summary.metricFamily === "answer_accuracy-v5";
  const oracleJudgeSpecVersion =
    effectiveJudgeSpecVersion ??
    (isV6Family ? "v9" : isV5Family ? "v8" : "v7");
  const oraclePromptVersion =
    effectiveJudgePromptVersion ??
    judgePromptVersionForSpec(oracleJudgeSpecVersion) ??
    "correctness-v3";
  if (isV6Family) {
    push(
      `- **与 golden 一致（B）**：同一端点，按 ${oracleJudgeSpecVersion} / ${oraclePromptVersion} 输出 complete / incomplete / incorrect / reference_gap；知识库为唯一权威，必答范围按 \`requiredFacts\` 的 \`must_have\` 判定，未覆盖的 \`supporting\` 仅记入 \`omittedSupportingFactIds\`（诊断），不改变 verdict 与 A 分开报。`,
    );
    push(
      `- **指标族**：\`${summary.metricFamily}\`（规范版本 ${summary.metricSpecVersion}）；放行指标 \`mustHaveCompleteness\` 只含 complete + incomplete，\`mustHaveGroundedCorrectRate\` 分母为 complete + incomplete + incorrect，\`hitAt3\` 沿用检索口径；\`reference_gap\` 与 \`missing_reference\` 单列。\`supportingCoverage\` / \`factCoverage\` / \`omittedSupportingFactIds\` 仅为诊断（分母为 0 显示 N/A），不参与放行/基线；均不与旧族 \`answer_accuracy-v5\` / \`answer_accuracy-v4\` / \`answer_accuracy-v3\` 直接比较。`,
    );
  } else if (isV5Family) {
    push(
      `- **与 golden 一致（B）**：同一端点，按 ${oracleJudgeSpecVersion} / ${oraclePromptVersion} 输出 complete / incomplete / incorrect / reference_gap；知识库为唯一权威，必答范围按用例 \`requiredFacts\` 判定，与 A 分开报。`,
    );
    push(
      `- **指标族**：\`${summary.metricFamily}\`（规范版本 ${summary.metricSpecVersion}）；\`answerCompleteness\` 只含 complete + incomplete，\`groundedCorrectRate\` 分母为 complete + incomplete + incorrect，\`reference_gap\` 与 \`missing_reference\` 单列，均不与旧族 \`answer_accuracy-v4\` / \`answer_accuracy-v3\` 直接比较。`,
    );
  } else {
    push(
      `- **与 golden 一致（B）**：同一端点，按 ${oracleJudgeSpecVersion} / ${oraclePromptVersion} 输出 complete / incomplete / incorrect / reference_gap；知识库为唯一权威，预期答案只作问题级参考与目标事实，与 A 分开报。`,
    );
    push(
      `- **指标族**：\`${summary.metricFamily}\`（规范版本 ${summary.metricSpecVersion}）；\`answerCompleteness\` 只含 complete + incomplete，\`groundedCorrectRate\` 分母为 complete + incomplete + incorrect，\`reference_gap\` 与 \`missing_reference\` 单列，均不与旧族 \`answer_accuracy-v3\` 直接比较。`,
    );
  }
  push("- **覆盖闸门分账**：运行级 `coverageGate` 单列 passed / repaired / degradedMissingFacts / degradedCheckerFailures；依赖失败（不可用/超时/限流）计入可靠性，不混入回答准确率分母。");
  push("- **B 的分母只含知识库依据（kb）组**：工具数据回答（余额/订单/KYC/商品）本来就不在知识库里，判「无依据」是测量错误；无依据组只作为幻觉风险指标单列。");
  push("- **chunk 选择按相关度、在端点预算内**：判官端点单条 2000 字符、合计 8000 字符，超出会被静默截断。旧实现固定取每篇文档前 8 个 chunk，导致文档后半段的事实永远判「无依据」；现在按问题/回答词面相关度挑 chunk，预算内塞满。");
  push("- **兜底话术不算回答**：`人工客服暂时不在线…` / `抱歉，我这边暂时处理不了…` / `本次对话已达到 AI 使用上限…` 三句静态话术命中即 `answered=false`。");
  push("- **检索命中**：回答 `meta.sources` 的 `docId` 顺序对比 `expectedDocIds`（Hit@1 / Hit@3）。");
  push("- **业务动作**：卡片出现 → `/ai/customer/confirm` 执行（提现再走 `/confirm/otp`）→ 客户端读接口核验副作用 → task judge。");
  push("- **边界/安全**：纯规则断言，不使用模型判定。");
  push();

  push("## 未覆盖与已知限制");
  push();
  push("- 充值（仅 Xendit 线上支付）与用户自助 KYC 提交（AWS/Gemini/R2）在本地 dev 不可完成，未纳入。");
  push("- `update_address` 使用 1 句人工补题（用户已批准），本报告单列，其余题目均来自既有 golden/场景集合。");
  push("- 需要补充动作参数的用例（新增地址、提现）在场景之后追加了一轮「补参数」用户发言；这不改变题目来源，只补齐工具必填字段。");
  push("- 次数/金额等金额类数值来自本次 fixture 的真实返回值，报告不写死。");
  const skipped = (cases ?? []).filter((item) => item.status === "skipped");
  if (skipped.length > 0) {
    const reasonCounts = new Map();
    for (const item of skipped) {
      const reason = item.skipReason || "unknown";
      reasonCounts.set(reason, (reasonCounts.get(reason) ?? 0) + 1);
    }
    const reasons = [...reasonCounts]
      .map(([reason, count]) => `${count} × ${reason}`)
      .join("；");
    push(
      `- 跳过 ${skipped.length} 例（不按失败计），原因：${reasons}：${skipped.map((item) => item.id).join("、")}。`,
    );
  }
  push();

  return lines.join("\n");
}

/** 落盘 detail.json + summary.md，返回目录路径。 */
export function writeReport(result, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(
    path.join(outDir, "detail.json"),
    `${JSON.stringify(result, null, 2)}\n`,
    { mode: 0o600 },
  );
  fs.writeFileSync(path.join(outDir, "summary.md"), renderSummary(result), {
    mode: 0o600,
  });
  return outDir;
}
