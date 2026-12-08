import { describe, expect, it } from 'vitest';
import {
  auditSourceLabel,
  formatAuditChange,
  formatAuditClock,
  formatAuditTime,
  formatAuditValue,
  groupAuditEntriesByDate,
  isTestAuditReason,
} from '@/lib/audit-format';

describe('formatAuditValue', () => {
  it('会话状态数字按模块翻译，未知模块保持原样', () => {
    expect(formatAuditValue('status=2', { module: 'ai-support-chat' })).toBe(
      '已归档',
    );
    expect(formatAuditValue(1, { module: 'customer_service' })).toBe('正常');
    expect(formatAuditValue(3, { module: 'customer_service' })).toBe('免打扰');
    expect(formatAuditValue(2, { module: 'ai-eval' })).toBe('2');
  });

  it('状态键值对按枚举翻译，未知枚举回退原文', () => {
    expect(formatAuditValue('status=ACTIVE')).toBe('状态：生效中');
    expect(formatAuditValue('state=DRAFT')).toBe('状态：草稿');
    expect(formatAuditValue('status=WHATEVER')).toBe('status=WHATEVER');
    expect(formatAuditValue('PENDING/OPEN')).toBe('待处理 · 待处理');
    expect(formatAuditValue('enforce')).toBe('强制拦截');
  });

  it('版本类模块裸数字显示为 vN', () => {
    expect(formatAuditValue(3, { module: 'ai-prompt' })).toBe('v3');
    expect(formatAuditValue('12', { module: 'knowledge-base' })).toBe('v12');
    expect(formatAuditValue('active')).toBe('生效中');
    expect(formatAuditValue('unbound', { source: 'flow-binding' })).toBe(
      '未绑定',
    );
  });

  it('JSON 收敛为摘要，chunks/sentences 优先展示', () => {
    expect(formatAuditValue(JSON.stringify([{ key: 'budget' }]))).toBe(
      '数组(1 项)',
    );
    expect(formatAuditValue(JSON.stringify({ a: 1, b: 2 }))).toBe('对象(2 键)');
    expect(
      formatAuditValue(JSON.stringify({ chunks: 12, sentences: 34 })),
    ).toBe('12 个分段 / 34 个句子');
  });

  it('空值与超长文本', () => {
    expect(formatAuditValue(null)).toBe('—');
    expect(formatAuditValue('')).toBe('—');
    expect(formatAuditValue('x'.repeat(120))).toBe(`${'x'.repeat(80)}…`);
    expect(formatAuditValue('to=abc', { module: 'ai-flows' })).toBe('abc');
  });
});

describe('formatAuditChange', () => {
  it('原值相同显示无变更', () => {
    expect(
      formatAuditChange('status=2', 'status=2', { module: 'ai-support-chat' }),
    ).toBe('无变更');
  });

  it('会话状态从正常到归档', () => {
    expect(
      formatAuditChange('status=1', 'status=2', { module: 'ai-support-chat' }),
    ).toBe('正常 → 已归档');
  });

  it('流程绑定加版本前缀', () => {
    expect(
      formatAuditChange('def-1', 'def-2', { source: 'flow-binding' }),
    ).toBe('版本 def-1 → def-2');
    expect(
      formatAuditChange('unbound', 'def-2', { source: 'flow-binding' }),
    ).toBe('版本 未绑定 → def-2');
  });

  it('JSON 摘要相同但原文不同时标注内容有调整', () => {
    const from = JSON.stringify([{ key: 'budget', label: '预算' }]);
    const to = JSON.stringify([{ key: 'budget', label: '预算 v2' }]);
    expect(formatAuditChange(from, to)).toBe('数组(1 项)（内容有调整）');
  });

  it('单边为空与双边为空', () => {
    expect(formatAuditChange(null, 'BASELINE')).toBe('— → BASELINE');
    expect(formatAuditChange('old', null)).toBe('old → —');
    expect(formatAuditChange(null, null)).toBe('—');
  });
});

describe('formatAuditTime', () => {
  it('使用固定本地格式，不跟随系统 locale', () => {
    const iso = new Date(2026, 11, 9, 8, 5, 3).toISOString();
    expect(formatAuditTime(iso)).toBe('2026-12-09 08:05:03');
    expect(formatAuditClock(iso)).toBe('08:05:03');
    expect(formatAuditTime(null)).toBe('—');
    expect(formatAuditTime('not-a-date')).toBe('not-a-date');
  });
});

describe('isTestAuditReason', () => {
  it('识别 e2e / smoke / test / 测试，不误伤普通原因', () => {
    expect(isTestAuditReason('e2e: rotate conversation')).toBe(true);
    expect(isTestAuditReason('local smoke cleanup')).toBe(true);
    expect(isTestAuditReason('test run')).toBe(true);
    expect(isTestAuditReason('回归测试')).toBe(true);
    expect(isTestAuditReason('manual-rollback')).toBe(false);
    expect(isTestAuditReason(null)).toBe(false);
  });
});

describe('auditSourceLabel', () => {
  it('翻译已知来源并回退未知值', () => {
    expect(auditSourceLabel('operation-log')).toBe('操作日志');
    expect(auditSourceLabel('flow-binding')).toBe('流程绑定');
    expect(auditSourceLabel('legacy')).toBe('legacy');
    expect(auditSourceLabel(null)).toBe('—');
  });
});

describe('groupAuditEntriesByDate', () => {
  it('按本地日期分组，组内保持原顺序', () => {
    const now = new Date(2026, 11, 9, 12, 0, 0);
    const entries = [
      { id: 'a', createdAt: new Date(2026, 11, 9, 10, 0, 0).toISOString() },
      { id: 'b', createdAt: new Date(2026, 11, 9, 8, 0, 0).toISOString() },
      { id: 'c', createdAt: new Date(2026, 11, 8, 20, 0, 0).toISOString() },
      { id: 'd', createdAt: new Date(2026, 10, 1, 20, 0, 0).toISOString() },
    ];

    const groups = groupAuditEntriesByDate(entries, now);
    expect(groups.map((group) => group.label)).toEqual([
      '今天',
      '昨天',
      '11月1日',
    ]);
    expect(groups[0].entries.map((entry) => entry.id)).toEqual(['a', 'b']);
    expect(groups[1].entries.map((entry) => entry.id)).toEqual(['c']);
  });

  it('非法时间归入未知日期且不丢记录', () => {
    const groups = groupAuditEntriesByDate(
      [{ id: 'x', createdAt: 'not-a-date' }],
      new Date(2026, 11, 9),
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].label).toBe('未知日期');
    expect(groups[0].entries).toHaveLength(1);
  });
});
