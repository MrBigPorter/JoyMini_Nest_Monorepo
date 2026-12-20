/**
 * 统一运行上下文：报告、缓存与外部运行使用同一组版本字段，
 * 避免 judgeSpecVersion / judgePromptVersion / metricFamily 各自取值漂移。
 *
 * 六个字段：
 *   metricFamily、metricSpecVersion、judgeSpecVersion、judgePromptVersion、
 *   datasetContractVersion、requiredFactsFingerprint
 *
 * datasetContractVersion 与 requiredFactsFingerprint 的规范化规则镜像服务端
 * `required-facts.ts`（canonicalRequiredFacts/V2 + sha256(canonicalJson)），
 * 输入为即将上送的外部快照 cases。
 */
import { createHash } from "node:crypto";

import {
  METRIC_FAMILY,
  METRIC_SPEC_VERSION,
  metricFamilyForMetricSpec,
  metricSpecVersionForJudgeSpec,
} from "./metrics-spec.mjs";

const SOURCE_REF_FIELDS = [
  "documentVersionId",
  "docKey",
  "chunkId",
  "sectionPath",
];

export const REQUIRED_FACTS_V2_CONTRACT_VERSION = "required_facts_v2";
export const REQUIRED_FACTS_LEGACY_CONTRACT_VERSION = "legacy_v1";

const isPlainObject = (value) =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const isEssentiality = (value) =>
  value === "must_have" || value === "supporting";

/** 判官输入规范版本与提示词的固定配对；未知版本不配对。 */
export function judgePromptVersionForSpec(specVersion) {
  if (specVersion === "v9") return "correctness-v5";
  if (specVersion === "v8") return "correctness-v4";
  if (specVersion === "v7") return "correctness-v3";
  if (specVersion === "v6") return "correctness-v2";
  if (specVersion === "v5") return "correctness-v1";
  return null;
}

export function canonicalJson(value) {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort();
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function canonicalRequiredFacts(value) {
  if (!Array.isArray(value)) return null;
  return value.filter(isPlainObject).map((item) => {
    const refs = Array.isArray(item.sourceRefs)
      ? item.sourceRefs.filter(isPlainObject).map((ref) => {
          const normalized = {};
          for (const field of SOURCE_REF_FIELDS) {
            const raw = ref[field];
            if (typeof raw === "string" && raw.trim().length > 0) {
              normalized[field] = raw.trim();
            }
          }
          return normalized;
        })
      : [];
    return {
      factId: typeof item.factId === "string" ? item.factId.trim() : "",
      factText: typeof item.factText === "string" ? item.factText.trim() : "",
      sourceRefs: refs,
    };
  });
}

export function canonicalRequiredFactsV2(value) {
  if (!Array.isArray(value)) return null;
  return value.filter(isPlainObject).map((item) => {
    const refs = Array.isArray(item.sourceRefs)
      ? item.sourceRefs
          .filter(isPlainObject)
          .map((ref) => {
            const normalized = {};
            for (const field of SOURCE_REF_FIELDS) {
              const raw = ref[field];
              if (typeof raw === "string" && raw.trim().length > 0) {
                normalized[field] = raw.trim();
              }
            }
            return normalized;
          })
          .sort((a, b) => {
            const aKey = SOURCE_REF_FIELDS.map((f) => a[f] ?? "").join(
              "\u0000",
            );
            const bKey = SOURCE_REF_FIELDS.map((f) => b[f] ?? "").join(
              "\u0000",
            );
            return aKey.localeCompare(bKey);
          })
      : [];
    const rawEssentiality = item.essentiality;
    const essentiality = isEssentiality(rawEssentiality)
      ? rawEssentiality
      : undefined;
    return {
      factId: typeof item.factId === "string" ? item.factId.trim() : "",
      factText: typeof item.factText === "string" ? item.factText.trim() : "",
      ...(essentiality ? { essentiality } : {}),
      sourceRefs: refs,
    };
  });
}

/** 每条事实带合法 essentiality 且至少一条 must_have。 */
export function isRequiredFactsV2(value) {
  if (!Array.isArray(value) || value.length === 0) return false;
  let mustHave = 0;
  for (const item of value) {
    if (!isPlainObject(item)) return false;
    if (!isEssentiality(item.essentiality)) return false;
    if (item.essentiality === "must_have") mustHave += 1;
  }
  return mustHave > 0;
}

/** 仅当存在 v2 事实且不存在非 v2 的 requiredFacts 时为 required_facts_v2。 */
export function datasetContractVersionOfCases(cases) {
  if (!Array.isArray(cases)) return REQUIRED_FACTS_LEGACY_CONTRACT_VERSION;
  let hasV2 = false;
  let hasLegacyFacts = false;
  for (const item of cases) {
    if (!isPlainObject(item)) continue;
    const facts = item.requiredFacts;
    if (!Array.isArray(facts) || facts.length === 0) continue;
    if (isRequiredFactsV2(facts)) hasV2 = true;
    else hasLegacyFacts = true;
  }
  return hasV2 && !hasLegacyFacts
    ? REQUIRED_FACTS_V2_CONTRACT_VERSION
    : REQUIRED_FACTS_LEGACY_CONTRACT_VERSION;
}

export function requiredFactsFingerprintOfCases(cases) {
  if (!Array.isArray(cases)) return null;
  const hasV2Shape = cases.some((item) => {
    if (!isPlainObject(item)) return false;
    const facts = item.requiredFacts;
    return (
      Array.isArray(facts) &&
      facts.some(
        (fact) => isPlainObject(fact) && fact.essentiality !== undefined,
      )
    );
  });
  const normalized = cases
    .map((item) => {
      const record = isPlainObject(item) ? item : {};
      return {
        caseId: typeof record.caseId === "string" ? record.caseId : "",
        requiredFacts: hasV2Shape
          ? (canonicalRequiredFactsV2(record.requiredFacts) ?? [])
          : (canonicalRequiredFacts(record.requiredFacts) ?? []),
      };
    })
    .sort((a, b) => a.caseId.localeCompare(b.caseId));
  return createHash("sha256")
    .update(canonicalJson(normalized))
    .digest("hex");
}

/**
 * 构建统一运行上下文；所有字段来自这一处派生。
 * - metricFamily 只由 metricSpecVersion 决定
 * - judgePromptVersion 只由 judgeSpecVersion 的固定配对决定（不采信观测值）
 * - datasetContractVersion / requiredFactsFingerprint 由快照 cases 派生
 */
export function buildRunContext({
  judgeSpecVersion,
  metricSpecVersion,
  cases = null,
  datasetContractVersion = null,
  requiredFactsFingerprint = null,
}) {
  const resolvedJudgeSpec = judgeSpecVersion ?? null;
  const resolvedMetricSpec = String(
    metricSpecVersion ??
      metricSpecVersionForJudgeSpec(resolvedJudgeSpec) ??
      METRIC_SPEC_VERSION,
  );
  return {
    metricFamily: metricFamilyForMetricSpec(resolvedMetricSpec),
    metricSpecVersion: resolvedMetricSpec,
    judgeSpecVersion: resolvedJudgeSpec,
    judgePromptVersion: judgePromptVersionForSpec(resolvedJudgeSpec),
    datasetContractVersion:
      datasetContractVersion ??
      (cases ? datasetContractVersionOfCases(cases) : REQUIRED_FACTS_LEGACY_CONTRACT_VERSION),
    requiredFactsFingerprint:
      requiredFactsFingerprint ??
      (cases ? requiredFactsFingerprintOfCases(cases) : null),
  };
}

/** 上下文自检：返回不一致原因列表；空数组表示版本组合与配对一致。 */
export function runContextMismatches(context) {
  const reasons = [];
  if (!context || typeof context !== "object") return ["missing run context"];
  if (!context.judgeSpecVersion) {
    reasons.push("judgeSpecVersion missing");
  } else {
    const pairedPrompt = judgePromptVersionForSpec(context.judgeSpecVersion);
    if (pairedPrompt && context.judgePromptVersion !== pairedPrompt) {
      reasons.push(
        `judgePromptVersion ${context.judgePromptVersion ?? "missing"} does not match pairing for ${context.judgeSpecVersion} (${pairedPrompt})`,
      );
    }
    const pairedMetric = metricSpecVersionForJudgeSpec(
      context.judgeSpecVersion,
    );
    if (String(context.metricSpecVersion ?? "") !== pairedMetric) {
      reasons.push(
        `metricSpecVersion ${context.metricSpecVersion ?? "missing"} does not match pairing for ${context.judgeSpecVersion} (${pairedMetric})`,
      );
    }
  }
  const expectedFamily = metricFamilyForMetricSpec(context.metricSpecVersion);
  if (context.metricFamily !== expectedFamily) {
    reasons.push(
      `metricFamily ${context.metricFamily ?? "missing"} does not match metricSpecVersion ${context.metricSpecVersion} (${expectedFamily})`,
    );
  }
  if (
    context.datasetContractVersion === REQUIRED_FACTS_V2_CONTRACT_VERSION &&
    context.judgeSpecVersion === "v9" &&
    !context.requiredFactsFingerprint
  ) {
    reasons.push("requiredFactsFingerprint missing for required_facts_v2");
  }
  return reasons;
}

/** 当前默认上下文（规范版本 8 / answer_accuracy-v6 / v9 / correctness-v5）。 */
export const CURRENT_METRIC_FAMILY = METRIC_FAMILY;
