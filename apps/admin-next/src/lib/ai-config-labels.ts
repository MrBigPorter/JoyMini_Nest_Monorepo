import type {
  AiConfigGroup,
  AiConfigSource,
  AiConfigValue,
} from '@/type/types';

/** 配置分组展示名与顺序；未登记分组回退原始 key。 */
export const AI_CONFIG_GROUP_LABELS: Record<AiConfigGroup, string> = {
  switches: '功能开关',
  security: '安全',
  intent: '意图与路由',
  retrieval: '检索',
  ingest: '知识入库',
  support: '转人工与 SLA',
  usage: '用量配额',
  retention: '保留期',
  model: '模型',
  eval: '评测门禁',
  session: '会话属性',
  memory: '长期记忆',
};

export const AI_CONFIG_GROUP_ORDER: AiConfigGroup[] = [
  'switches',
  'security',
  'intent',
  'retrieval',
  'ingest',
  'support',
  'usage',
  'retention',
  'model',
  'eval',
  'session',
  'memory',
];

export const AI_CONFIG_SOURCE_LABELS: Record<AiConfigSource, string> = {
  db: '配置中心',
  env: '环境变量',
  default: '默认值',
};

export function aiConfigGroupLabel(group: string): string {
  return AI_CONFIG_GROUP_LABELS[group as AiConfigGroup] ?? group;
}

/** 配置值的人类可读展示；不存原值时也绝不显示 undefined。 */
export function formatAiConfigValue(
  value: AiConfigValue | null | undefined,
): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? '开启' : '关闭';
  if (Array.isArray(value)) return `${value.length} 项`;
  if (typeof value === 'object') {
    const text = JSON.stringify(value);
    return text.length > 60 ? `${text.slice(0, 60)}…` : text;
  }
  return String(value);
}
