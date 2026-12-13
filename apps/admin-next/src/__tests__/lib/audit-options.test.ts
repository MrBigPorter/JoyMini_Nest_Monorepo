import { describe, expect, it } from 'vitest';
import {
  actionsForModules,
  buildActionOptions,
  buildModuleOptions,
} from '@/lib/audit-options';
import type { AuditFacets } from '@/type/types';

const facets: AuditFacets = {
  from: '2026-12-02T00:00:00.000Z',
  to: '2026-12-09T00:00:00.000Z',
  days: 7,
  modules: [
    { value: 'ai-eval', count: 5 },
    { value: 'ai-prompt', count: 3 },
    { value: 'ai-unknown-x', count: 1 },
  ],
  actions: [
    { value: 'promote', count: 4 },
    { value: 'rollback', count: 3 },
  ],
  pairs: [
    { module: 'ai-eval', action: 'promote', count: 4 },
    { module: 'ai-eval', action: 'cancel', count: 1 },
    { module: 'ai-prompt', action: 'rollback', count: 3 },
    // 流程专属动作即使出现在分面里也不能进入操作日志下拉。
    { module: 'ai-flows', action: 'SWITCH', count: 2 },
  ],
};

describe('buildModuleOptions', () => {
  it('有计数、已选中或未知模块可见，其余收进折叠区', () => {
    const { visible, hidden } = buildModuleOptions(facets, ['ai-memory']);
    expect(visible.map((item) => item.value)).toEqual(
      expect.arrayContaining([
        'ai-eval',
        'ai-prompt',
        'ai-unknown-x',
        'ai-memory',
      ]),
    );
    expect(visible.some((item) => item.value === 'knowledge-base')).toBe(false);
    expect(hidden.some((item) => item.value === 'knowledge-base')).toBe(true);
    // 未知模块只要有计数就始终可见。
    expect(hidden.some((item) => item.value === 'ai-unknown-x')).toBe(false);
  });

  it('已选中的零计数模块保持可见', () => {
    const { visible } = buildModuleOptions(facets, ['knowledge-base']);
    expect(visible.some((item) => item.value === 'knowledge-base')).toBe(true);
  });
});

describe('actionsForModules', () => {
  it('未选模块时返回操作日志全量动作，不含流程专属动作', () => {
    const { values, narrowed } = actionsForModules(facets, []);
    expect(narrowed).toBe(true);
    expect(values).toContain('clean');
    expect(values).not.toContain('SWITCH');
    expect(values).not.toContain('BIND');
  });

  it('选中模块后按分面收窄', () => {
    const { values, narrowed } = actionsForModules(facets, ['ai-eval']);
    expect(narrowed).toBe(true);
    expect(values).toEqual(['cancel', 'promote']);
  });

  it('分面里只有流程动作时回退全量并标记未收窄', () => {
    const { values, narrowed } = actionsForModules(facets, ['ai-flows']);
    expect(narrowed).toBe(false);
    expect(values).toContain('clean');
  });
});

describe('buildActionOptions', () => {
  it('按中文名排序，重名动作补原始值', () => {
    const options = buildActionOptions(['restore', 'resume', 'clean']);
    expect(options.map((option) => option.label)).toEqual([
      '恢复（restore）',
      '恢复（resume）',
      '清理',
    ]);
  });

  it('当前选中值不在候选里时保留', () => {
    const options = buildActionOptions(['promote'], 'cancel');
    expect(options.some((option) => option.value === 'cancel')).toBe(true);
  });
});
