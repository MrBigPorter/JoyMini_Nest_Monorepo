/**
 * 质检卡片证据选择：把「按消息标识找链路」的规则从组件里拆出来。
 *
 * 规则（quality-console-trust D6）：
 * - 有消息标识且命中 `aiMessageId` / `triggerMessageId` → 精确
 * - 只有会话链路、没有对应消息 → 回退最新，但必须标近似
 * - 一条链路都没有 → 没有证据，由调用方渲染「证据已过期」
 *
 * 不做按时间窗猜测：错配的证据比没有证据更危险。
 */

export type TraceMatch = 'exact' | 'approx' | 'none';

export interface TraceCandidate {
  id: string;
  aiMessageId?: string | null;
  triggerMessageId?: string | null;
}

export interface TracePick<T extends TraceCandidate> {
  trace: T | null;
  match: TraceMatch;
}

export function pickTraceForMessage<T extends TraceCandidate>(
  traces: T[],
  messageId: string | null | undefined,
): TracePick<T> {
  if (traces.length === 0) return { trace: null, match: 'none' };
  if (messageId) {
    const exact = traces.find(
      (trace) =>
        trace.aiMessageId === messageId || trace.triggerMessageId === messageId,
    );
    if (exact) return { trace: exact, match: 'exact' };
  }
  return { trace: traces[0], match: 'approx' };
}

export interface FailedSpanLike {
  type?: string | null;
  status?: string | null;
  error?: string | null;
  /** 链路写入时记录的附加信息；provider 故障分类在 failureKind。 */
  metadata?: { failureKind?: string | null } | null;
}

/** 失败步骤：带 error，或 status 明确不是 OK/SUCCESS。 */
export function selectFailedSpans<T extends FailedSpanLike>(spans: T[]): T[] {
  return spans.filter((span) => {
    if (span.error) return true;
    const status = (span.status ?? '').toUpperCase();
    return status !== '' && status !== 'OK' && status !== 'SUCCESS';
  });
}

const SPAN_TYPE_ATTRIBUTION: Record<string, string> = {
  llm: '模型生成',
  rag: '知识检索',
  tool: '工具调用',
  intent: '意图识别',
};

/**
 * provider 故障分类 → 质检建议归因。
 *
 * 值域与后端 classifyProviderFailure() 对齐：只有「失败 span 本身能证实」的
 * 类别才映射成失败类型，避免把模型答错（内容问题，链路里没有失败 span）
 * 和服务故障混为一谈。`non_retryable` 不猜，回落阶段名。
 */
const FAILURE_KIND_ATTRIBUTION: Record<string, string> = {
  timeout: '服务故障',
  rate_limit: '服务故障',
  server_error: '服务故障',
  network: '服务故障',
  aborted: '用户放弃',
};

/**
 * 从第一个失败 span 推断归因；只认已登记的 type，其余返回 null，
 * 由界面保持「未给出建议」而不是编一个。
 *
 * 模型生成阶段失败且带 provider 故障分类时，直接给出失败类型
 * （如「服务故障（模型生成阶段）」），不再停在阶段名上；
 * 旧链路没有分类字段时保持原行为。
 */
export function suggestAttribution(
  failed: FailedSpanLike[],
): string | null {
  const span = failed[0];
  const type = span?.type;
  if (!type) return null;
  const stage = SPAN_TYPE_ATTRIBUTION[type];
  if (!stage) return null;
  if (type === 'llm') {
    const kind = span.metadata?.failureKind;
    const kindLabel = kind ? FAILURE_KIND_ATTRIBUTION[kind] : undefined;
    if (kindLabel) return `${kindLabel}（模型生成阶段）`;
  }
  return stage;
}
