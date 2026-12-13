/**
 * 会话属性抽取器：模型按 schema 产出候选，失败回退确定性抽取。
 *
 * ── 设计要点 ──
 * 1. 模型只产「候选」，写入前仍由 context-state-utils 按 schema 校验；
 *    这里提前归一化数值、拒绝敏感文本，避免明显非法的值进入合并阶段。
 * 2. 开关关闭 / 命中注入 / 无配置 / 超时 / 解析失败 → 确定性抽取兜底，绝不阻塞回答。
 * 3. 抽取调用带 tag，SSE 桥按 tag 过滤，token 不会漏进用户可见流；
 *    usage 仍由 on_chat_model_end 记账（不过滤结束事件）。
 */
import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import { detectInjection } from '@api/client/ai-customer/injection-detector';
import { parseJsonPayload } from '@api/common/ai/parse-json-payload';
import { isSensitiveMemoryValue } from '@api/common/ai/sensitive-value';
import { buildSessionAttributePrompt } from '@api/common/ai/session-attribute-prompt';
import type { SessionAttributeDef } from '@api/common/ai/session-attribute-schema';
import {
  getEffectiveSessionAttributeSchema,
  isSessionAttributeLlmEnabled,
} from '@api/common/ai/session-attribute-runtime';
import { incCounter } from '@api/common/metrics/metrics';
import { createLlmFromConfig } from '@api/client/ai-customer/graph/llm-factory';
import type { LlmProviderConfig } from '@api/client/ai-customer/graph/llm-factory';
import {
  AttributeCandidateMap,
  ContextStateUpdate,
  applyUserSlots,
  extractSlotCancellations,
  extractUserSlots,
  normalizeAttributeNumber,
  updateContextState,
} from './context-state-utils';
import { sanitizeSlotText } from './slot-schema';

export const ATTRIBUTE_EXTRACT_TIMEOUT_MS = 2500;
export const ATTRIBUTE_EXTRACT_MAX_TOKENS = 256;
export const ATTRIBUTE_EXTRACT_TAG = 'attribute-extraction';
export const ATTRIBUTE_EXTRACT_MAX_INPUT_CHARS = 2000;

export type AttributeExtractionFailure =
  | 'disabled'
  | 'injection'
  | 'empty'
  | 'no_config'
  | 'timeout'
  | 'parse_failed'
  | 'llm_error'
  | 'invalid';

export interface AttributeExtractionResult {
  ok: boolean;
  attributes: AttributeCandidateMap;
  cancellations: string[];
  /** 模型返回但未写入的键，只含键名与原因枚举，不含值。 */
  dropped: AttributeDroppedKey[];
  reason?: AttributeExtractionFailure;
  /** 本轮模型调用耗时；未调用模型时为 0。 */
  latencyMs: number;
}

export interface AttributeDroppedKey {
  key: string;
  reason: 'unregistered' | 'invalid';
}

export interface NormalizedAttributeExtraction {
  attributes: AttributeCandidateMap;
  cancellations: string[];
  dropped: AttributeDroppedKey[];
}

/**
 * 按 schema 归一化一个候选值。
 * number 只接受可确定数字；text 清洗后按 maxChars 截断并拒绝敏感值。
 */
export function validateAttributeValue(
  def: SessionAttributeDef,
  raw: unknown,
): string | null {
  if (raw === null || raw === undefined) return null;

  if (def.valueType === 'number') {
    if (typeof raw === 'number') {
      return Number.isFinite(raw) ? String(raw) : null;
    }
    if (typeof raw !== 'string') return null;
    return normalizeAttributeNumber(raw);
  }

  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const cleaned = sanitizeSlotText(String(raw)).slice(0, def.maxChars).trim();
  if (!cleaned) return null;
  if (!/[\p{L}\p{N}]/u.test(cleaned)) return null;
  if (isSensitiveMemoryValue(cleaned)) return null;
  return cleaned;
}

/**
 * 容错解析模型输出：只保留 schema 中存在的键，值经 `validateAttributeValue`。
 * 结构非法（缺 attributes 对象）返回 null，由调用方回退。
 */
export function normalizeAttributeExtraction(
  raw: unknown,
  schema: readonly SessionAttributeDef[],
): NormalizedAttributeExtraction | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const attributesRaw = record.attributes;
  if (
    !attributesRaw ||
    typeof attributesRaw !== 'object' ||
    Array.isArray(attributesRaw)
  ) {
    return null;
  }

  const defs = new Map(schema.map((def) => [def.key, def]));
  const attributes: AttributeCandidateMap = {};
  const dropped: AttributeDroppedKey[] = [];
  for (const [key, value] of Object.entries(
    attributesRaw as Record<string, unknown>,
  )) {
    const def = defs.get(key);
    if (!def) {
      dropped.push({ key, reason: 'unregistered' });
      continue;
    }
    const validated = validateAttributeValue(def, value);
    if (validated !== null) {
      attributes[key] = validated;
    } else {
      dropped.push({ key, reason: 'invalid' });
    }
  }

  const cancellations: string[] = [];
  if (Array.isArray(record.cancellations)) {
    for (const key of record.cancellations) {
      if (typeof key === 'string' && defs.has(key)) {
        cancellations.push(key);
      }
    }
  }

  return { attributes, cancellations, dropped };
}

/**
 * 合并模型候选与确定性候选：同键模型优先，确定性只补缺；取消取并集。
 */
export function mergeWithDeterministic(
  llm: NormalizedAttributeExtraction | null,
  text: string,
  schema: readonly SessionAttributeDef[],
): { attributes: AttributeCandidateMap; cancellations: string[] } {
  const deterministic = extractUserSlots(text, schema);
  const deterministicCancellations = extractSlotCancellations(text, schema);
  return {
    attributes: { ...deterministic, ...(llm?.attributes ?? {}) },
    cancellations: [
      ...new Set([
        ...deterministicCancellations,
        ...(llm?.cancellations ?? []),
      ]),
    ],
  };
}

function contentToString(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && 'text' in part) {
          return String((part as { text: unknown }).text ?? '');
        }
        return '';
      })
      .join('');
  }
  return '';
}

function classifyLlmError(error: unknown): AttributeExtractionFailure {
  const code = (error as { code?: unknown })?.code;
  if (code === 'ATTRIBUTE_EXTRACT_TIMEOUT') return 'timeout';
  return 'llm_error';
}

/** 调用一次模型做属性抽取；失败分类返回，不抛错。 */
export async function extractAttributesWithLlm(
  text: string,
  schema: readonly SessionAttributeDef[],
  llmConfig: LlmProviderConfig | null | undefined,
): Promise<AttributeExtractionResult> {
  const input = sanitizeSlotText(text).slice(
    0,
    ATTRIBUTE_EXTRACT_MAX_INPUT_CHARS,
  );
  if (!input) {
    return {
      ok: false,
      attributes: {},
      cancellations: [],
      dropped: [],
      reason: 'empty',
      latencyMs: 0,
    };
  }
  if (!llmConfig) {
    return {
      ok: false,
      attributes: {},
      cancellations: [],
      dropped: [],
      reason: 'no_config',
      latencyMs: 0,
    };
  }
  if (schema.length === 0) {
    return {
      ok: false,
      attributes: {},
      cancellations: [],
      dropped: [],
      reason: 'empty',
      latencyMs: 0,
    };
  }

  const startedAt = Date.now();
  let raw = '';
  try {
    const model = createLlmFromConfig(llmConfig, {
      temperature: 0,
      maxTokens: ATTRIBUTE_EXTRACT_MAX_TOKENS,
    });
    const call = model.invoke(
      [
        new SystemMessage(buildSessionAttributePrompt(schema)),
        new HumanMessage(`<message>\n${input}\n</message>`),
      ],
      { tags: [ATTRIBUTE_EXTRACT_TAG] },
    );

    let timer: NodeJS.Timeout | undefined;
    try {
      const result = await Promise.race([
        call,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(
              Object.assign(new Error('attribute extraction timeout'), {
                code: 'ATTRIBUTE_EXTRACT_TIMEOUT',
              }),
            );
          }, ATTRIBUTE_EXTRACT_TIMEOUT_MS);
        }),
      ]);
      raw = contentToString((result as any)?.content);
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch (error) {
    return {
      ok: false,
      attributes: {},
      cancellations: [],
      dropped: [],
      reason: classifyLlmError(error),
      latencyMs: Date.now() - startedAt,
    };
  }

  const normalized = normalizeAttributeExtraction(
    parseJsonPayload(raw),
    schema,
  );
  if (!normalized) {
    return {
      ok: false,
      attributes: {},
      cancellations: [],
      dropped: [],
      reason: 'parse_failed',
      latencyMs: Date.now() - startedAt,
    };
  }

  return {
    ok: true,
    attributes: normalized.attributes,
    cancellations: normalized.cancellations,
    dropped: normalized.dropped,
    latencyMs: Date.now() - startedAt,
  };
}

export interface ResolveSessionAttributesOptions {
  /** 当前生效 schema；缺省读取配置中心（非法值已由 runtime 回落）。 */
  schema?: readonly SessionAttributeDef[];
  /** 聊天模型配置；缺省或为 null 时只走确定性抽取。 */
  llmConfig?: LlmProviderConfig | null;
  /** 测试或特殊链路可显式跳过模型调用。 */
  skipLlm?: boolean;
}

export interface ResolvedSessionAttributes {
  update: ContextStateUpdate;
  /** 本轮属性来源：llm=模型候选生效；deterministic=回退；none=无可写入。 */
  source: 'llm' | 'deterministic' | 'none';
  /** 仅回退时给出原因，用于日志与指标。 */
  reason?: AttributeExtractionFailure;
  latencyMs: number;
}

/**
 * 一轮对话的属性解析入口：读取 schema → 注入/开关判定 → 模型抽取 →
 * 与确定性候选合并 → 交给 updateContextState 做最终校验与写入。
 *
 * 任何失败都降级为确定性抽取；本函数不抛错，不影响主回答链路。
 */
export async function resolveSessionAttributes(
  previous: Parameters<typeof updateContextState>[0],
  text: string,
  options: ResolveSessionAttributesOptions = {},
): Promise<ResolvedSessionAttributes> {
  const schema = options.schema ?? getEffectiveSessionAttributeSchema();
  const trimmed = (text ?? '').trim();
  if (!trimmed || schema.length === 0) {
    return {
      update: updateContextState(previous, text, {}, schema, []),
      source: 'none',
      reason: 'empty',
      latencyMs: 0,
    };
  }

  const deterministicOnly = (
    reason: AttributeExtractionFailure,
    latencyMs = 0,
  ): ResolvedSessionAttributes => {
    const merged = mergeWithDeterministic(null, trimmed, schema);
    const update = updateContextState(
      previous,
      trimmed,
      merged.attributes,
      schema,
      merged.cancellations,
    );
    recordExtractionMetrics(
      'fallback',
      reason,
      latencyMs,
      update.slotDiagnostics?.extractedKeys ?? [],
      'deterministic',
    );
    if (update.slotDiagnostics) recordSlotDiagnostics(update.slotDiagnostics);
    return {
      update,
      source: 'deterministic',
      reason,
      latencyMs,
    };
  };

  if (detectInjection(trimmed).detected) {
    return deterministicOnly('injection');
  }
  if (options.skipLlm || !isSessionAttributeLlmEnabled()) {
    return deterministicOnly('disabled');
  }

  const extraction = await extractAttributesWithLlm(
    trimmed,
    schema,
    options.llmConfig,
  );

  if (!extraction.ok) {
    return deterministicOnly(
      extraction.reason ?? 'llm_error',
      extraction.latencyMs,
    );
  }

  const merged = mergeWithDeterministic(extraction, trimmed, schema);
  const hasCandidate =
    Object.keys(merged.attributes).length > 0 ||
    merged.cancellations.length > 0;
  const update = updateContextState(
    previous,
    trimmed,
    merged.attributes,
    schema,
    merged.cancellations,
  );
  recordExtractionMetrics(
    'ok',
    undefined,
    extraction.latencyMs,
    update.slotDiagnostics?.extractedKeys ?? [],
    'llm',
  );
  for (const item of extraction.dropped) {
    incCounter('ai_session_fact_dropped_total', {
      key: item.key,
      reason: item.reason,
    });
  }
  if (update.slotDiagnostics) recordSlotDiagnostics(update.slotDiagnostics);

  return {
    update,
    source: hasCandidate ? 'llm' : 'none',
    latencyMs: extraction.latencyMs,
  };
}

function recordExtractionMetrics(
  result: 'ok' | 'fallback',
  reason: AttributeExtractionFailure | undefined,
  latencyMs: number,
  extractedKeys: string[],
  source: 'llm' | 'deterministic',
): void {
  const label = reason ? `${result}:${reason}` : result;
  incCounter('ai_session_attribute_llm_total', { result: label });
  if (latencyMs > 0) {
    // 注册表只有 counter/gauge，延迟以累加 counter 记录，均值 = total / count。
    incCounter(
      'ai_session_attribute_llm_latency_ms_total',
      { result: label },
      latencyMs,
    );
  }
  for (const key of extractedKeys) {
    incCounter('ai_session_fact_extracted_total', { key, source });
  }
}

/** 写诊断指标：只含键名与原因枚举，不含值或用户原文。 */
export function recordSlotDiagnostics(
  diagnostics: ReturnType<typeof applyUserSlots>['diagnostics'],
): void {
  for (const key of diagnostics.conflictKeys) {
    incCounter('ai_session_fact_conflict_total', { key });
  }
  for (const key of diagnostics.droppedKeys) {
    incCounter('ai_session_fact_dropped_total', { key, reason: 'invalid' });
  }
}
