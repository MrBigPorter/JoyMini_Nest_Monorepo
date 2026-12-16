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

describe('数据集治理 API 客户端', () => {
  beforeEach(() => {
    for (const fn of Object.values(http)) fn.mockClear();
  });

  it('创建与更新数据集支持 schema 与治理元数据', async () => {
    await aiQualityApi.createDataset({
      name: 'rag-new',
      description: '新题集',
      inputSchema: {
        type: 'object',
        properties: { question: { type: 'string' } },
      },
      expectedOutputSchema: { type: 'object', properties: {} },
      metadata: { purpose: 'RAG 回归', owner: 'qa', status: 'active' },
    });
    expect(http.post).toHaveBeenCalledWith('/v1/admin/ai-eval/datasets', {
      name: 'rag-new',
      description: '新题集',
      inputSchema: {
        type: 'object',
        properties: { question: { type: 'string' } },
      },
      expectedOutputSchema: { type: 'object', properties: {} },
      metadata: { purpose: 'RAG 回归', owner: 'qa', status: 'active' },
    });

    await aiQualityApi.updateDataset('ds-1', {
      description: '新描述',
      inputSchema: { type: 'object', properties: {} },
    });
    expect(http.patch).toHaveBeenCalledWith('/v1/admin/ai-eval/datasets/ds-1', {
      description: '新描述',
      inputSchema: { type: 'object', properties: {} },
    });
  });

  it('治理元数据、克隆、预校验与 draft-diff 走新端点', async () => {
    await aiQualityApi.updateDatasetMetadata('ds-1', {
      status: 'frozen',
      reason: '留出保护',
    });
    expect(http.patch).toHaveBeenCalledWith(
      '/v1/admin/ai-eval/datasets/ds-1/metadata',
      { status: 'frozen', reason: '留出保护' },
    );

    await aiQualityApi.cloneDataset('ds-1', {
      name: 'ds-1-copy',
      purpose: '派生回归',
      owner: 'qa',
    });
    expect(http.post).toHaveBeenCalledWith(
      '/v1/admin/ai-eval/datasets/ds-1/clone',
      { name: 'ds-1-copy', purpose: '派生回归', owner: 'qa' },
    );

    await aiQualityApi.precheckDatasetImport('ds-1', {
      rows: [{ externalKey: 'k1', question: '问', answer: '答' }],
      sourceFormat: 'paste',
      allowHoldoutLeak: true,
    });
    expect(http.post).toHaveBeenCalledWith(
      '/v1/admin/ai-eval/datasets/ds-1/precheck',
      {
        rows: [{ externalKey: 'k1', question: '问', answer: '答' }],
        sourceFormat: 'paste',
        allowHoldoutLeak: true,
      },
    );

    await aiQualityApi.getDatasetDraftDiff('ds-1');
    expect(http.get).toHaveBeenCalledWith(
      '/v1/admin/ai-eval/datasets/ds-1/draft-diff',
    );
  });

  it('软删除数据集走 DELETE 端点并透传原因', async () => {
    await aiQualityApi.deleteDataset('ds-1', { reason: '清理废数据' });
    expect(http.delete).toHaveBeenCalledWith(
      '/v1/admin/ai-eval/datasets/ds-1',
      { params: { reason: '清理废数据' } },
    );
  });

  it('导入用例支持 externalKey、expectedAnswer 与 source', async () => {
    await aiQualityApi.importDatasetCases('ds-1', {
      cases: [
        {
          externalKey: 'k1',
          question: '问',
          answer: '答',
          expectedAnswer: '期望',
          expected: { docIds: ['d1'] },
          metadata: { source: 'import' },
          tags: ['回归'],
        },
      ],
    });
    expect(http.post).toHaveBeenCalledWith(
      '/v1/admin/ai-eval/datasets/ds-1/import',
      {
        cases: [
          {
            externalKey: 'k1',
            question: '问',
            answer: '答',
            expectedAnswer: '期望',
            expected: { docIds: ['d1'] },
            metadata: { source: 'import' },
            tags: ['回归'],
          },
        ],
      },
    );
  });

  it('版本列表、激活版本、发布（必填原因）、激活回滚与钉住用例读取', async () => {
    await aiQualityApi.listDatasetVersions('ds-1');
    expect(http.get).toHaveBeenCalledWith(
      '/v1/admin/ai-eval/config/datasets/ds-1/versions',
    );

    await aiQualityApi.getActiveDatasetVersion('ds-1');
    expect(http.get).toHaveBeenCalledWith(
      '/v1/admin/ai-eval/config/datasets/ds-1/versions/active',
    );

    await aiQualityApi.publishDatasetVersion('ds-1', { reason: '首版发布' });
    expect(http.post).toHaveBeenCalledWith(
      '/v1/admin/ai-eval/config/datasets/ds-1/versions/publish',
      { reason: '首版发布' },
    );

    await aiQualityApi.activateDatasetVersion('ds-1', 'ver-1');
    expect(http.post).toHaveBeenCalledWith(
      '/v1/admin/ai-eval/config/datasets/ds-1/versions/ver-1/activate',
      {},
    );

    await aiQualityApi.readDatasetVersionCases('ds-1', 'ver-1', {
      page: 2,
      pageSize: 50,
    });
    expect(http.get).toHaveBeenCalledWith(
      '/v1/admin/ai-eval/config/datasets/ds-1/versions/ver-1/cases',
      { page: 2, pageSize: 50 },
    );
  });
});
