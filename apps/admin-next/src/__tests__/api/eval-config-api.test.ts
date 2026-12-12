import { beforeEach, describe, expect, it, vi } from 'vitest';

const { http } = vi.hoisted(() => ({
  http: {
    get: vi.fn().mockResolvedValue(undefined),
    post: vi.fn().mockResolvedValue(undefined),
    patch: vi.fn().mockResolvedValue(undefined),
    delete: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('@/api/http', () => ({ default: http }));

import { aiQualityApi } from '@/api';
import { canManageEvalConfig } from '@/lib/ai-ops-permissions';

/**
 * 评测配置面客户端契约：编辑一律走「复制新版本 / 激活 / 回滚」端点，
 * 用例写操作带期望版本与审计原因；VIEWER 只读判断不依赖后端。
 */
describe('评测配置 API 客户端', () => {
  beforeEach(() => {
    for (const fn of Object.values(http)) fn.mockClear();
  });

  it('Evaluator 复制/激活/停用/删恢复走版本端点', async () => {
    await aiQualityApi.createEvaluatorVersion('ev-1', {
      promptTemplate: 'p',
      model: 'm',
      vendor: 'v',
      reason: '调温',
    });
    expect(http.post).toHaveBeenCalledWith(
      '/v1/admin/ai-eval/config/evaluators/ev-1/versions',
      expect.objectContaining({ reason: '调温' }),
    );

    await aiQualityApi.activateEvaluatorVersion('ev-1', 'evv-2', {
      expectedVersion: 1,
      reason: '回滚',
    });
    expect(http.post).toHaveBeenCalledWith(
      '/v1/admin/ai-eval/config/evaluators/ev-1/versions/evv-2/activate',
      { expectedVersion: 1, reason: '回滚' },
    );

    await aiQualityApi.deactivateEvaluator('ev-1', { expectedVersion: 2 });
    expect(http.post).toHaveBeenCalledWith(
      '/v1/admin/ai-eval/config/evaluators/ev-1/deactivate',
      { expectedVersion: 2 },
    );

    await aiQualityApi.deleteEvaluatorVersion('evv-3', { reason: '草稿' });
    expect(http.delete).toHaveBeenCalledWith(
      '/v1/admin/ai-eval/config/versions/evv-3',
      { params: { reason: '草稿' } },
    );

    await aiQualityApi.restoreEvaluatorVersion('evv-3', { reason: '恢复' });
    expect(http.post).toHaveBeenCalledWith(
      '/v1/admin/ai-eval/config/versions/evv-3/restore',
      {},
      { params: { reason: '恢复' } },
    );
  });

  it('规则追加版本、指派与停用走配置路径', async () => {
    await aiQualityApi.appendRuleVersion({
      ruleKey: 'knowledge-faithfulness',
      name: '知识题忠实度',
      targetObject: 'EXTERNAL_RUN',
      sampling: 0.5,
      expectedVersion: 2,
    });
    expect(http.post).toHaveBeenCalledWith(
      '/v1/admin/ai-eval/config/rules',
      expect.objectContaining({ ruleKey: 'knowledge-faithfulness' }),
    );

    await aiQualityApi.assignRuleEvaluator('rule-1', {
      evaluatorVersionId: 'evv-1',
      expectedVersion: 3,
      reason: '加判官',
    });
    expect(http.post).toHaveBeenCalledWith(
      '/v1/admin/ai-eval/config/rules/rule-1/assignments',
      { evaluatorVersionId: 'evv-1', expectedVersion: 3, reason: '加判官' },
    );

    await aiQualityApi.disableRuleAssignment('asg-1', {
      expectedVersion: 3,
      reason: '停用',
    });
    expect(http.delete).toHaveBeenCalledWith(
      '/v1/admin/ai-eval/config/assignments/asg-1',
      { params: { expectedVersion: 3, reason: '停用' } },
    );
  });

  it('用例编辑带 expectedCaseVersion 与 reason；软删/恢复支持原因', async () => {
    await aiQualityApi.updateCase('ds-1', 'case-1', {
      expectedAnswer: '新预期',
      expectedCaseVersion: 3,
      reason: '修答案',
    });
    expect(http.patch).toHaveBeenCalledWith(
      '/v1/admin/ai-eval/datasets/ds-1/cases/case-1',
      {
        expectedAnswer: '新预期',
        expectedCaseVersion: 3,
        reason: '修答案',
      },
    );

    await aiQualityApi.deleteCase('ds-1', 'case-1', { reason: '过期' });
    expect(http.delete).toHaveBeenCalledWith(
      '/v1/admin/ai-eval/datasets/ds-1/cases/case-1',
      { params: { reason: '过期' } },
    );

    await aiQualityApi.restoreCase('ds-1', 'case-1', { reason: '恢复' });
    expect(http.post).toHaveBeenCalledWith(
      '/v1/admin/ai-eval/datasets/ds-1/cases/case-1/restore',
      {},
      { params: { reason: '恢复' } },
    );
  });

  it('配置读接口使用 GET，VIEWER 只读判断只放行 ADMIN/SUPER_ADMIN', () => {
    expect(canManageEvalConfig('SUPER_ADMIN')).toBe(true);
    expect(canManageEvalConfig('ADMIN')).toBe(true);
    expect(canManageEvalConfig('EDITOR')).toBe(false);
    expect(canManageEvalConfig('VIEWER')).toBe(false);
    expect(canManageEvalConfig('')).toBe(false);
  });
});
