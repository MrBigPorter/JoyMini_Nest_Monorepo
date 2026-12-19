/**
 * 审计记录的人类可读格式化。
 *
 * 后端把 from/to 按原值落库：可能是数字、`status=2` 这类键值对，也可能是
 * 整份配置 JSON。时间线只负责给运营看的摘要，原始值保留在详情抽屉里。
 * 所有映射都只针对已知模块/键，未知值一律回退原文，避免误标。
 */

export interface AuditFormatContext {
  /** 记录所属模块，用于按模块解释数字与键值。 */
  module?: string | null;
  /** 数据来源：operation-log / flow-binding。 */
  source?: string | null;
}

/** 会话状态模块：1 正常 / 2 已归档 / 3 免打扰。 */
const CONVERSATION_STATUS_MODULES = new Set([
  'ai-support-chat',
  'customer_service',
]);

const CONVERSATION_STATUS_LABELS: Record<string, string> = {
  '1': '正常',
  '2': '已归档',
  '3': '免打扰',
};

/** 版本号类模块：裸数字展示为 vN。 */
const VERSION_MODULES = new Set(['ai-prompt', 'ai-flows', 'knowledge-base']);

/** 后端常见的状态枚举 → 中文。 */
const STATUS_VALUE_LABELS: Record<string, string> = {
  ACTIVE: '生效中',
  inactive: '已停用',
  INACTIVE: '已停用',
  DRAFT: '草稿',
  draft: '草稿',
  ARCHIVED: '已归档',
  MUTED: '免打扰',
  DELETED: '已删除',
  // 安全事件 NEW 才是「待处理」；反馈队列 PENDING 统一叫「待分诊」，
  // 反馈处理结论 OPEN 叫「未处理」，避免同一句里两个「待处理」表不同东西。
  NEW: '待处理',
  PENDING: '待分诊',
  OPEN: '未处理',
  REVIEWED: '已复核',
  NO_ISSUE: '无问题',
  FALSE_POSITIVE: '误报',
  RESOLVED: '已解决',
  IGNORED: '已忽略',
  ENABLED: '已启用',
  DISABLED: '已停用',
  advisory: '仅提示',
  enforce: '强制拦截',
};

// 时间格式化与其它页共用同一套实现，避免各页时间格式不一致。
export {
  formatClock as formatAuditClock,
  formatDateTimeWithSeconds as formatAuditTime,
} from './datetime';

function summarizeJson(parsed: unknown): string | null {
  if (Array.isArray(parsed)) return `数组(${parsed.length} 项)`;
  if (parsed && typeof parsed === 'object') {
    const record = parsed as Record<string, unknown>;
    const chunks = record.chunks;
    const sentences = record.sentences;
    if (typeof chunks === 'number' || typeof sentences === 'number') {
      return `${typeof chunks === 'number' ? chunks : 0} 个分段 / ${
        typeof sentences === 'number' ? sentences : 0
      } 个句子`;
    }
    return `对象(${Object.keys(record).length} 键)`;
  }
  return null;
}

function isJsonText(text: string): boolean {
  return text.startsWith('[') || text.startsWith('{');
}

function truncate(text: string): string {
  return text.length > 80 ? `${text.slice(0, 80)}…` : text;
}

function labelStatusValue(raw: string): string | null {
  return STATUS_VALUE_LABELS[raw] ?? null;
}

/** 把 `PENDING/OPEN` 这类复合值逐段翻译；任一段不认识就放弃整体翻译。 */
function labelSlashComposite(text: string): string | null {
  if (!text.includes('/')) return null;
  const parts = text.split('/');
  const labels = parts.map((part) => labelStatusValue(part));
  if (labels.some((label) => label === null)) return null;
  return labels.join(' · ');
}

function formatValueText(text: string, ctx: AuditFormatContext): string {
  const trimmed = text.trim();
  if (trimmed === '') return '—';

  // 后端历史数据里偶有 `to=xxx` 的写法，展示时去掉多余前缀。
  const normalized = trimmed.startsWith('to=') ? trimmed.slice(3) : trimmed;

  if (isJsonText(normalized)) {
    try {
      const summary = summarizeJson(JSON.parse(normalized));
      if (summary) return summary;
    } catch {
      // 不是合法 JSON，按普通文本处理。
    }
  }

  const moduleName = ctx.module ?? '';
  const isConversationStatus = CONVERSATION_STATUS_MODULES.has(moduleName);
  const statusMatch = /^(?:status|state)=(.+)$/i.exec(normalized);

  if (statusMatch) {
    const value = statusMatch[1];
    if (isConversationStatus && CONVERSATION_STATUS_LABELS[value]) {
      return CONVERSATION_STATUS_LABELS[value];
    }
    const label = labelStatusValue(value);
    if (label) return `状态：${label}`;
    return normalized;
  }

  if (isConversationStatus && CONVERSATION_STATUS_LABELS[normalized]) {
    return CONVERSATION_STATUS_LABELS[normalized];
  }

  if (VERSION_MODULES.has(moduleName) && /^\d+$/.test(normalized)) {
    return `v${normalized}`;
  }

  if (normalized === 'active') return '生效中';
  if (normalized === 'unbound') return '未绑定';

  const chunksMatch = /^chunks=(\d+)$/.exec(normalized);
  if (chunksMatch) return `分段：${chunksMatch[1]}`;

  const sentencesMatch = /^sentences=(\d+)$/.exec(normalized);
  if (sentencesMatch) return `句子：${sentencesMatch[1]}`;

  const composite = labelSlashComposite(normalized);
  if (composite) return composite;

  // 后端有的模块直接落枚举原文（如发布门禁的 advisory/enforce）。
  const bare = labelStatusValue(normalized);
  if (bare) return bare;

  return truncate(normalized);
}

/**
 * 单个 from/to 值的展示文案。
 * 数字按模块解释（会话状态 / 版本号），其余回退为文本。
 */
export function formatAuditValue(
  value: string | number | null | undefined,
  ctx: AuditFormatContext = {},
): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'number') {
    if (CONVERSATION_STATUS_MODULES.has(ctx.module ?? '')) {
      return CONVERSATION_STATUS_LABELS[String(value)] ?? String(value);
    }
    if (VERSION_MODULES.has(ctx.module ?? '')) return `v${value}`;
    return String(value);
  }
  return formatValueText(value, ctx);
}

/**
 * from → to 的展示文案。
 * 原值相同显示「无变更」；JSON 摘要相同但原文不同时标注「内容有调整」。
 */
export function formatAuditChange(
  from: string | number | null | undefined,
  to: string | number | null | undefined,
  ctx: AuditFormatContext = {},
): string {
  const hasFrom = from !== null && from !== undefined;
  const hasTo = to !== null && to !== undefined;

  if (!hasFrom && !hasTo) return '—';
  if (hasFrom && hasTo && from === to) return '无变更';

  const fromLabel = hasFrom ? formatAuditValue(from, ctx) : '—';
  const toLabel = hasTo ? formatAuditValue(to, ctx) : '—';

  // 流程绑定审计展示的是版本 id，加「版本」前缀更好读。
  if (ctx.source === 'flow-binding') {
    return `版本 ${fromLabel} → ${toLabel}`;
  }

  // 整份配置 JSON 的 from/to 原文不同，但摘要都是「数组(9 项)」。
  if (hasFrom && hasTo && fromLabel === toLabel) {
    return `${fromLabel}（内容有调整）`;
  }

  if (!hasFrom) return `— → ${toLabel}`;
  if (!hasTo) return `${fromLabel} → —`;
  return `${fromLabel} → ${toLabel}`;
}

/** 原因里带 e2e/smoke/test/测试 的记录是自动化或联调产生的。 */
export function isTestAuditReason(reason: string | null | undefined): boolean {
  if (!reason) return false;
  return /(?:^|[^a-z])(?:e2e|smoke|test|testing)(?:[^a-z]|$)|测试/i.test(
    reason,
  );
}

export function auditSourceLabel(source: string | null | undefined): string {
  if (source === 'operation-log') return '操作日志';
  if (source === 'flow-binding') return '流程绑定';
  return source || '—';
}

export interface AuditDateGroup<T> {
  /** 本地日期，YYYY-MM-DD */
  key: string;
  /** 今天 / 昨天 / M月D日 */
  label: string;
  entries: T[];
}

function localDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function dateLabel(date: Date, now: Date): string {
  const today = startOfLocalDay(now);
  const target = startOfLocalDay(date);
  const diffDays = Math.round(
    (today.getTime() - target.getTime()) / (24 * 60 * 60 * 1000),
  );
  if (diffDays === 0) return '今天';
  if (diffDays === 1) return '昨天';
  const prefix =
    target.getFullYear() === today.getFullYear()
      ? ''
      : `${target.getFullYear()}年`;
  return `${prefix}${target.getMonth() + 1}月${target.getDate()}日`;
}

/**
 * 按本地日期分组，组内保持后端返回顺序（时间倒序）。
 * 无法解析的时间归到「未知日期」，不丢记录。
 */
export function groupAuditEntriesByDate<T extends { createdAt: string }>(
  entries: T[],
  now: Date = new Date(),
): AuditDateGroup<T>[] {
  const groups: AuditDateGroup<T>[] = [];
  const index = new Map<string, AuditDateGroup<T>>();

  for (const entry of entries) {
    const parsed = new Date(entry.createdAt);
    const valid = !Number.isNaN(parsed.getTime());
    const key = valid ? localDateKey(parsed) : 'unknown';
    let group = index.get(key);
    if (!group) {
      group = {
        key,
        label: valid ? dateLabel(parsed, now) : '未知日期',
        entries: [],
      };
      index.set(key, group);
      groups.push(group);
    }
    group.entries.push(entry);
  }

  return groups;
}
