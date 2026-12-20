// 只测 controller 的委托行为：把带 ESM 依赖的 service 全部替换成空类。
/* eslint-disable @typescript-eslint/unbound-method -- 测试里把原型方法当值传给 Reflect.getMetadata，不存在 this 绑定风险 */
jest.mock('./rag.service', () => ({ RagService: class {} }));
jest.mock('./rag-sync.service', () => ({ RagSyncService: class {} }));
jest.mock('./rag-index-reconcile.service', () => ({
  RagIndexReconcileService: class {},
}));
jest.mock('./rag-faithfulness.service', () => ({
  RagFaithfulnessService: class {},
}));
jest.mock('@api/client/ai-customer/knowledge/kb-version.service', () => ({
  KbVersionService: class {},
}));
jest.mock('@api/client/ai-customer/knowledge/rag-retrieval.service', () => ({
  RagRetrievalService: class {},
}));

import { RagController } from './rag.controller';
import { CorpusFingerprintService } from '@api/common/knowledge/corpus-fingerprint.service';
import { ROLES_KEY } from '../auth/roles.decorator';
import { Role } from '@lucky/shared';

describe('RagController 删除/恢复权限', () => {
  it('delete 与 restore 只对 SUPER_ADMIN / ADMIN 开放（VIEWER 403）', () => {
    expect(
      Reflect.getMetadata(ROLES_KEY, RagController.prototype.delete),
    ).toEqual([Role.SUPER_ADMIN, Role.ADMIN]);
    expect(
      Reflect.getMetadata(ROLES_KEY, RagController.prototype.restore),
    ).toEqual([Role.SUPER_ADMIN, Role.ADMIN]);
  });
});

/**
 * 只覆盖语料指纹只读端点：响应必须给整体指纹、逐文档明细、待激活列表，
 * 且不能把 chunk 正文带出控制器。
 */
describe('RagController GET meta/corpus-fingerprint', () => {
  const prisma = {
    knowledgeDocument: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 'doc-uuid-1',
          docId: 'account-guide',
          locale: 'en',
          title: 'Account Guide',
          version: 2,
          activeVersion: 2,
          processStatus: 'indexed',
          documentChunks: [
            { documentVersion: 2, chunkIndex: 0, content: 'secret chunk text' },
            { documentVersion: 2, chunkIndex: 1, content: 'second chunk' },
          ],
        },
      ]),
    },
  };
  const controller = new RagController(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    new CorpusFingerprintService(prisma as never),
    {} as never,
    {} as never,
  );

  it('返回整体指纹、逐文档明细与待激活列表，且不含正文', async () => {
    const result = await controller.getCorpusFingerprint();

    expect(result.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(result.pendingActivation).toEqual([]);
    expect(result.docs).toHaveLength(1);
    expect(Object.keys(result.docs[0]).sort()).toEqual(
      [
        'activeChunkCount',
        'activeChunkHash',
        'activeVersion',
        'docId',
        'id',
        'locale',
        'title',
      ].sort(),
    );
    expect(JSON.stringify(result)).not.toContain('secret chunk text');
    expect(JSON.stringify(result)).not.toContain('second chunk');
  });
});

/**
 * v5 correctness：expectedAnswer 是 B 判定的唯一参照物，
 * controller 必须原样透传，不能在这里做二次裁剪或拼接。
 */
describe('RagController judge expectedAnswer 透传', () => {
  it('把 expectedAnswer 原样传给 faithfulness service', async () => {
    const judge = jest.fn().mockResolvedValue({ faithful: true });
    const controller = new RagController(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { judge } as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const result = await controller.judge({
      question: '退款多久到账？',
      answer: '3–5 个工作日。',
      expectedAnswer: '退款审核通过后 3–5 个工作日到账。',
    });

    expect(judge).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedAnswer: '退款审核通过后 3–5 个工作日到账。',
      }),
    );
    expect(result).toEqual({ faithful: true });
  });

  it('v6 角色证据字段原样透传', async () => {
    const judge = jest.fn().mockResolvedValue({ faithful: true });
    const controller = new RagController(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { judge } as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await controller.judge({
      question: 'q',
      answer: 'a',
      expectedAnswer: 'expected',
      expectedDocIds: ['golden'],
      citedDocIds: ['cited'],
      citedChunkIds: ['c1'],
      repeats: 1,
    });

    expect(judge).toHaveBeenCalledWith({
      question: 'q',
      answer: 'a',
      sources: undefined,
      expectedDocIds: ['golden'],
      citedDocIds: ['cited'],
      citedChunkIds: ['c1'],
      expectedAnswer: 'expected',
      repeats: 1,
    });
  });

  it('v8 requiredFacts 与 judgeSpecVersion 原样透传', async () => {
    const judge = jest.fn().mockResolvedValue({ faithful: null });
    const controller = new RagController(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { judge } as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const requiredFacts = [
      {
        factId: 'refund_timing',
        factText: '退款审核通过后 3–5 个工作日到账',
        sourceRefs: [{ docKey: 'refund-policy' }],
      },
    ];

    await controller.judge({
      question: '退款多久到账？',
      answer: '3–5 个工作日。',
      requiredFacts,
      judgeSpecVersion: 'v8',
    });

    expect(judge).toHaveBeenCalledWith(
      expect.objectContaining({
        requiredFacts,
        judgeSpecVersion: 'v8',
      }),
    );
  });
});

describe('RagController 事实抽取回填', () => {
  it('仅 SUPER_ADMIN / ADMIN 可触发，先校验文档存在再委托抽取', async () => {
    const getById = jest.fn().mockResolvedValue({ id: 'doc-1' });
    const extractForVersion = jest.fn().mockResolvedValue({
      status: 'ready',
      factSetId: 'fs-1',
      reused: false,
      factCount: 2,
    });
    const controller = new RagController(
      { getById } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { extractForVersion } as never,
    );

    await expect(controller.extractVersionFacts('doc-1', 2)).resolves.toEqual({
      status: 'ready',
      factSetId: 'fs-1',
      reused: false,
      factCount: 2,
    });
    expect(getById).toHaveBeenCalledWith('doc-1');
    expect(extractForVersion).toHaveBeenCalledWith('doc-1', 2, {
      force: false,
    });
    expect(
      Reflect.getMetadata(
        ROLES_KEY,
        RagController.prototype.extractVersionFacts,
      ),
    ).toEqual([Role.SUPER_ADMIN, Role.ADMIN]);
  });

  it('force=true 时把强制重抽选项传给服务层', async () => {
    const getById = jest.fn().mockResolvedValue({ id: 'doc-1' });
    const extractForVersion = jest.fn().mockResolvedValue({
      status: 'ready',
      factSetId: 'fs-1',
      reused: false,
      factCount: 30,
    });
    const controller = new RagController(
      { getById } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { extractForVersion } as never,
    );

    await controller.extractVersionFacts('doc-1', 9, 'true');

    expect(extractForVersion).toHaveBeenCalledWith('doc-1', 9, {
      force: true,
    });
  });
});
