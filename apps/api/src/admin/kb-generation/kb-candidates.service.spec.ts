jest.mock('meilisearch', () => ({ Meilisearch: class {} }));

import { BadRequestException } from '@nestjs/common';
import { KbCandidatesService } from './kb-candidates.service';

const PENDING_EXAMPLE = {
  id: 'cand-1',
  kind: 'INTENT_EXAMPLE',
  status: 'PENDING',
  text: 'how long do refunds take?',
  targetDomain: 'rag',
  locale: 'en',
  normalizedHash: 'hash-old',
  documentId: 'doc-1',
  documentVersion: 3,
  payload: null,
  needsReview: true,
};

function build(options: { candidate?: any; candidates?: any[] } = {}) {
  const prisma = {
    kbGenerationCandidate: {
      findUnique: jest.fn(async () => options.candidate ?? PENDING_EXAMPLE),
      findMany: jest.fn(async () => options.candidates ?? []),
      update: jest.fn(async () => ({})),
      updateMany: jest.fn(async () => ({ count: 1 })),
      groupBy: jest.fn(async () => []),
      count: jest.fn(async () => 0),
    },
    knowledgeDocument: {
      findUnique: jest.fn(async () => ({
        id: 'doc-1',
        docId: 'kb-refund',
        domain: 'wallet',
        deletedAt: null,
        version: 3,
      })),
    },
    kbSyntheticGolden: {
      create: jest.fn(async () => ({ id: 'golden-1' })),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    intentExample: {
      count: jest.fn(async () => 10),
    },
  } as any;
  prisma.$transaction = jest.fn(async (fn: (tx: unknown) => Promise<void>) =>
    fn(prisma),
  );

  const intentExamplesService = {
    appendCandidateExample: jest.fn(async () => ({ domain: 'rag', count: 1 })),
    removeCandidateExample: jest.fn(async () => ({
      removed: 1,
      count: 2,
      newVersion: 5,
    })),
  } as any;

  const intentDomainService = {
    assertEnabled: jest.fn(async (label: string) => ({ label })),
  } as any;

  const keywordAutoApply = {
    applyPendingCandidate: jest.fn(async () => ({ outcome: 'applied' })),
    rollbackKeyword: jest.fn(),
  } as any;

  const generationService = {
    regenerate: jest.fn(async () => ({ enqueued: true, runId: 'run-1' })),
  } as any;

  const auditLog = {
    record: jest.fn(async () => undefined),
    recordTx: jest.fn(async () => ({ id: 'audit-1' })),
    finalizeDetails: jest.fn(async () => undefined),
  } as any;

  const service = new KbCandidatesService(
    prisma,
    intentExamplesService,
    intentDomainService,
    keywordAutoApply,
    generationService,
    auditLog,
  );

  return {
    service,
    prisma,
    intentExamplesService,
    intentDomainService,
    keywordAutoApply,
    generationService,
    auditLog,
  };
}

describe('KbCandidatesService.approve', () => {
  it('applies an intent example through the dual-write service', async () => {
    const { service, prisma, intentExamplesService, intentDomainService } =
      build();

    await service.approve('cand-1', {}, 'admin-1');

    expect(intentDomainService.assertEnabled).toHaveBeenCalledWith('rag');
    expect(intentExamplesService.appendCandidateExample).toHaveBeenCalledWith(
      'rag',
      PENDING_EXAMPLE.text,
      expect.objectContaining({ id: 'cand-1', locale: 'en' }),
      'admin-1',
    );
    expect(prisma.kbGenerationCandidate.update).toHaveBeenCalledWith({
      where: { id: 'cand-1' },
      data: expect.objectContaining({
        status: 'APPLIED',
        appliedBy: 'admin-1',
        reviewedBy: 'admin-1',
      }),
    });
  });

  it('retargets to an override domain before applying', async () => {
    const { service, intentExamplesService } = build();

    await service.approve('cand-1', { targetDomain: 'wallet' }, 'admin-1');

    expect(intentExamplesService.appendCandidateExample).toHaveBeenCalledWith(
      'wallet',
      expect.any(String),
      expect.any(Object),
      'admin-1',
    );
  });

  it('creates a synthetic golden row and never marks it as authentic', async () => {
    const { service, prisma } = build({
      candidate: {
        ...PENDING_EXAMPLE,
        kind: 'GOLDEN_QUERY',
        payload: { expectedDocIds: ['kb-refund-2'], lang: 'en' },
      },
    });

    await service.approve('cand-1', {}, 'admin-1');

    expect(prisma.kbSyntheticGolden.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        candidateId: 'cand-1',
        expectedDocIds: ['kb-refund-2'],
        sourceType: 'synthetic',
        enabled: true,
        approvedBy: 'admin-1',
      }),
    });
    expect(prisma.kbGenerationCandidate.update).toHaveBeenCalledWith({
      where: { id: 'cand-1' },
      data: expect.objectContaining({
        status: 'APPLIED',
        appliedRef: 'golden-1',
      }),
    });
  });

  it('delegates keywords to the reversible auto-apply path', async () => {
    const { service, keywordAutoApply } = build({
      candidate: { ...PENDING_EXAMPLE, kind: 'KEYWORD' },
    });

    await service.approve('cand-1', {}, 'admin-1');

    expect(keywordAutoApply.applyPendingCandidate).toHaveBeenCalledWith(
      'cand-1',
      'admin-1',
    );
  });

  it('surfaces the exact keyword guard reason on approval', async () => {
    const { service, keywordAutoApply } = build({
      candidate: { ...PENDING_EXAMPLE, kind: 'KEYWORD' },
    });
    keywordAutoApply.applyPendingCandidate.mockResolvedValue({
      outcome: 'pending',
      reason: 'keyword quota reached (20/20); remove some keywords first',
    });

    await expect(service.approve('cand-1', {}, 'admin-1')).rejects.toThrow(
      'keyword quota reached (20/20)',
    );
  });

  it('rejects approval of non-pending candidates', async () => {
    const { service } = build({
      candidate: { ...PENDING_EXAMPLE, status: 'APPLIED' },
    });

    await expect(service.approve('cand-1', {}, 'admin-1')).rejects.toThrow(
      'Only PENDING candidates',
    );
  });
});

describe('KbCandidatesService.reject', () => {
  it('requires a pending candidate to reject', async () => {
    const { service, prisma } = build();
    prisma.kbGenerationCandidate.updateMany.mockResolvedValueOnce({
      count: 0,
    });

    await expect(
      service.reject('cand-1', 'duplicate', 'admin-1'),
    ).rejects.toThrow('Only PENDING candidates');
  });

  it('stores the reason and reviewer', async () => {
    const { service, prisma } = build();

    await service.reject('cand-1', 'duplicate', 'admin-1');

    expect(prisma.kbGenerationCandidate.updateMany).toHaveBeenCalledWith({
      where: { id: 'cand-1', status: 'PENDING' },
      data: expect.objectContaining({
        status: 'REJECTED',
        rejectReason: 'duplicate',
        reviewedBy: 'admin-1',
      }),
    });
  });
});

describe('KbCandidatesService.retarget', () => {
  it('only allows INTENT_EXAMPLE candidates', async () => {
    const { service } = build({
      candidate: { ...PENDING_EXAMPLE, kind: 'KEYWORD' },
    });

    await expect(
      service.retarget('cand-1', { targetDomain: 'wallet' }),
    ).rejects.toThrow('Only INTENT_EXAMPLE');
  });

  it('validates the target domain is enabled', async () => {
    const { service, intentDomainService } = build();
    intentDomainService.assertEnabled.mockRejectedValueOnce(
      new Error('unknown domain'),
    );

    await expect(
      service.retarget('cand-1', { targetDomain: 'nope' }),
    ).rejects.toThrow('unknown domain');
  });
});

describe('KbCandidatesService.batch', () => {
  it('requires confirm=true', async () => {
    const { service } = build();

    await expect(
      service.batch(
        {
          ids: ['cand-1'],
          action: 'approve',
          confirm: false,
        } as any,
        'admin-1',
      ),
    ).rejects.toThrow('confirm=true');
  });

  it('refuses to mix candidate kinds', async () => {
    const { service } = build({
      candidates: [
        { ...PENDING_EXAMPLE, id: 'a' },
        { ...PENDING_EXAMPLE, id: 'b', kind: 'KEYWORD' },
      ],
    });

    await expect(
      service.batch(
        { ids: ['a', 'b'], action: 'approve', confirm: true } as any,
        'admin-1',
      ),
    ).rejects.toThrow('cannot mix candidate kinds');
  });

  it('skips needsReview candidates unless explicitly included', async () => {
    const { service, keywordAutoApply } = build({
      candidates: [
        { ...PENDING_EXAMPLE, id: 'a', kind: 'KEYWORD', needsReview: true },
      ],
    });

    const result = await service.batch(
      { ids: ['a'], action: 'approve', confirm: true } as any,
      'admin-1',
    );

    expect(result).toEqual({
      applied: 0,
      rejected: 0,
      skipped: 1,
      failed: [],
    });
    expect(keywordAutoApply.applyPendingCandidate).not.toHaveBeenCalled();
  });

  it('still rejects needsReview candidates in a batch', async () => {
    // 驳回的用途就是清掉可疑候选，不该被「重点复核」这道批准门槛挡住。
    const { service, prisma } = build({
      candidates: [{ ...PENDING_EXAMPLE, id: 'a', needsReview: true }],
    });

    const result = await service.batch(
      { ids: ['a'], action: 'reject', confirm: true, reason: 'duplicate' } as any,
      'admin-1',
    );

    expect(result.rejected).toBe(1);
    expect(result.skipped).toBe(0);
    expect(prisma.kbGenerationCandidate.updateMany).toHaveBeenCalled();
  });

  it('blocks example batches that grow a domain by more than 10%', async () => {
    const { service } = build({
      candidates: [
        { ...PENDING_EXAMPLE, id: 'a', needsReview: false },
        { ...PENDING_EXAMPLE, id: 'b', needsReview: false },
      ],
    });

    // existing=10, incoming=2 → 20% > 10%
    await expect(
      service.batch(
        { ids: ['a', 'b'], action: 'approve', confirm: true } as any,
        'admin-1',
      ),
    ).rejects.toThrow('more than 10%');
  });

  it('allows the growth override and applies each candidate', async () => {
    const { service, intentExamplesService, auditLog } = build({
      candidates: [
        { ...PENDING_EXAMPLE, id: 'a', needsReview: false },
        { ...PENDING_EXAMPLE, id: 'b', needsReview: false },
      ],
    });

    const result = await service.batch(
      {
        ids: ['a', 'b'],
        action: 'approve',
        confirm: true,
        allowDomainGrowth: true,
      } as any,
      'admin-1',
    );

    expect(result.applied).toBe(2);
    expect(intentExamplesService.appendCandidateExample).toHaveBeenCalledTimes(
      2,
    );
    // 批量批准只写一条聚合审计，不逐条写。
    expect(auditLog.recordTx).toHaveBeenCalledTimes(1);
    expect(auditLog.recordTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        module: 'ai-kb-candidates',
        action: 'batch-approve',
        from: 'pending=2',
      }),
    );
    // 收尾把真实结果补回同一条审计，不新增第二条。
    expect(auditLog.finalizeDetails).toHaveBeenCalledWith('audit-1', {
      to: 'applied=2,rejected=0,failed=0',
    });
  });

  it('audit write failure blocks the whole batch (fail-closed)', async () => {
    const { service, intentExamplesService, auditLog } = build({
      candidates: [
        { ...PENDING_EXAMPLE, id: 'a', needsReview: false },
        { ...PENDING_EXAMPLE, id: 'b', needsReview: false },
      ],
    });
    auditLog.recordTx.mockRejectedValueOnce(new Error('audit down'));

    await expect(
      service.batch(
        {
          ids: ['a', 'b'],
          action: 'approve',
          confirm: true,
          allowDomainGrowth: true,
        } as any,
        'admin-1',
      ),
    ).rejects.toThrow('audit down');

    expect(intentExamplesService.appendCandidateExample).not.toHaveBeenCalled();
  });
});

describe('KbCandidatesService.undoApprove', () => {
  it('撤销意图例句：删除来源例句、写新快照并把候选放回待审', async () => {
    const { service, prisma, intentExamplesService, auditLog } = build({
      candidate: {
        ...PENDING_EXAMPLE,
        status: 'APPLIED',
        appliedAt: new Date(Date.now() - 60 * 60 * 1000),
        appliedRef: 'cand-1',
      },
    });

    const result = await service.undoApprove(
      'cand-1',
      { reason: '误批准' },
      'admin-1',
    );

    expect(intentExamplesService.removeCandidateExample).toHaveBeenCalledWith(
      'rag',
      { id: 'cand-1', text: PENDING_EXAMPLE.text },
      'admin-1',
    );
    expect(prisma.kbGenerationCandidate.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'cand-1', status: 'APPLIED' },
        data: expect.objectContaining({ status: 'PENDING', needsReview: true }),
      }),
    );
    // 一条审计，且带撤销前状态。
    expect(auditLog.recordTx).toHaveBeenCalledTimes(1);
    expect(auditLog.recordTx).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({
        action: 'undo-approve',
        from: expect.stringContaining('APPLIED'),
        to: 'PENDING',
        reason: '误批准',
      }),
    );
    expect(auditLog.record).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      undo: { removed: 1, count: 2, newVersion: 5 },
    });
  });

  it('撤销关键词：走 30 天回滚并回到待审', async () => {
    const { service, prisma, keywordAutoApply, auditLog } = build({
      candidate: {
        ...PENDING_EXAMPLE,
        kind: 'KEYWORD',
        status: 'AUTO_APPLIED',
        autoApplied: true,
        text: 'refund',
      },
    });
    keywordAutoApply.rollbackKeyword.mockResolvedValue({
      documentId: 'doc-1',
      keywords: ['refund'],
    });

    const result = await service.undoApprove('cand-1', {}, 'admin-1');

    expect(keywordAutoApply.rollbackKeyword).toHaveBeenCalledWith(
      'cand-1',
      'admin-1',
    );
    expect(prisma.kbGenerationCandidate.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'cand-1' },
        data: expect.objectContaining({ status: 'PENDING' }),
      }),
    );
    expect(auditLog.record).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ status: 'PENDING', documentId: 'doc-1' });
  });

  it('撤销 golden query：停用记录并保留溯源', async () => {
    const { service, prisma, auditLog } = build({
      candidate: {
        ...PENDING_EXAMPLE,
        kind: 'GOLDEN_QUERY',
        status: 'APPLIED',
        appliedAt: new Date(Date.now() - 60 * 60 * 1000),
        appliedRef: 'golden-1',
      },
    });

    await service.undoApprove('cand-1', {}, 'admin-1');

    expect(prisma.kbSyntheticGolden.updateMany).toHaveBeenCalledWith({
      where: { candidateId: 'cand-1', enabled: true },
      data: { enabled: false },
    });
    expect(prisma.kbGenerationCandidate.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'PENDING' }),
      }),
    );
    expect(auditLog.recordTx).toHaveBeenCalledTimes(1);
  });

  it('超过 7 天窗口拒绝撤销例句，且不删数据', async () => {
    const { service, intentExamplesService, prisma } = build({
      candidate: {
        ...PENDING_EXAMPLE,
        status: 'APPLIED',
        appliedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000),
      },
    });

    await expect(
      service.undoApprove('cand-1', {}, 'admin-1'),
    ).rejects.toMatchObject({ status: 409 });
    expect(intentExamplesService.removeCandidateExample).not.toHaveBeenCalled();
    expect(prisma.kbGenerationCandidate.updateMany).not.toHaveBeenCalled();
  });

  it('未批准的候选不能被撤销', async () => {
    const { service } = build();

    await expect(
      service.undoApprove('cand-1', {}, 'admin-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('KbCandidatesService.reopen', () => {
  it('把已拒绝候选放回待审并写一条审计', async () => {
    const { service, prisma, auditLog } = build({
      candidate: { ...PENDING_EXAMPLE, status: 'REJECTED' },
    });

    await service.reopen('cand-1', 'admin-1');

    expect(prisma.kbGenerationCandidate.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'cand-1', status: 'REJECTED' },
        data: expect.objectContaining({ status: 'PENDING' }),
      }),
    );
    expect(auditLog.record).toHaveBeenCalledTimes(1);
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'reopen',
        from: 'REJECTED',
        to: 'PENDING',
      }),
    );
  });

  it('非 REJECTED 状态返回 400', async () => {
    const { service, prisma } = build();
    prisma.kbGenerationCandidate.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(service.reopen('cand-1', 'admin-1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
