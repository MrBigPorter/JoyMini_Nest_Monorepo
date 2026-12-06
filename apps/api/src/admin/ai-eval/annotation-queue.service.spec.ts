import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AnnotationQueueService,
  PRELABEL_LABELER,
} from './annotation-queue.service';

function worksheetRow(caseId: string, turn: number, source?: string) {
  return JSON.stringify({
    caseId,
    conversationId: `conv-${caseId}`,
    turn,
    source,
    language: 'zh',
    intent: 'general',
    question: `q-${caseId}-${turn}`,
    answer: `a-${caseId}-${turn}`,
    labels: {},
  });
}

function annotationRow(overrides: Record<string, any>) {
  return {
    id: 'ann-1',
    runId: 'worksheet:worksheet-2026-11-21.jsonl',
    caseId: 'prod',
    turn: 1,
    labelerId: 'admin-1',
    correctness: null,
    comment: '',
    guidelineVersion: 'annotation-guide-v1',
    source: 'human',
    confidence: null,
    createdAt: new Date('2026-11-21T00:00:00Z'),
    updatedAt: new Date('2026-11-21T00:00:00Z'),
    ...overrides,
  };
}

function createPrisma() {
  return {
    aiEvalAnnotation: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
      upsert: jest
        .fn()
        .mockImplementation(async ({ create }: any) => annotationRow(create)),
      update: jest
        .fn()
        .mockImplementation(async ({ data }: any) => annotationRow(data)),
    },
    conversation: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
    },
    chatMessage: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    aiAnswerFeedback: {
      groupBy: jest.fn().mockResolvedValue([]),
    },
    aiTrace: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
    },
  };
}

describe('AnnotationQueueService · 工作表选择', () => {
  let dir: string;
  let service: AnnotationQueueService;
  let prisma: ReturnType<typeof createPrisma>;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'annotation-'));
    await writeFile(
      join(dir, 'worksheet-2026-11-21.jsonl'),
      `${worksheetRow('prod', 1, 'sim')}\n`,
    );
    await writeFile(
      join(dir, 'worksheet-smoke-2026-11-21.jsonl'),
      `${worksheetRow('smoke', 1, 'sim')}\n${worksheetRow('smoke', 2, 'sim')}\n`,
    );
    await writeFile(join(dir, 'notes.txt'), 'ignored');
    prisma = createPrisma();
    service = new AnnotationQueueService(prisma as any, {
      record: jest.fn().mockResolvedValue(undefined),
    } as any);
    (service as any).dir = dir;
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('默认仍选日期型工作表，smoke 不会顶掉运营队列', async () => {
    const result = await service.queue('admin-1', 'all');
    expect(result.rows.map((r) => r.caseId)).toEqual(['prod']);
  });

  it('显式指定 smoke 工作表时读取 smoke', async () => {
    const result = await service.queue(
      'admin-1',
      'all',
      'worksheet-smoke-2026-11-21.jsonl',
    );
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0].caseId).toBe('smoke');
  });

  it('工作表 traffic 按行 source 过滤，未知按 real，meta 如实回显', async () => {
    await writeFile(
      join(dir, 'worksheet-mixed-2026-11-21.jsonl'),
      [
        worksheetRow('real', 1, 'real'),
        worksheetRow('sim', 1, 'sim'),
        worksheetRow('accept', 1, 'acceptance'),
        worksheetRow('unknown', 1, 'mystery'),
        worksheetRow('missing', 1),
      ].join('\n'),
    );
    const name = 'worksheet-mixed-2026-11-21.jsonl';

    const real = await service.queue('admin-1', 'all', name, {
      traffic: 'real',
    });
    expect(real.rows.map((row) => row.caseId).sort()).toEqual([
      'missing',
      'real',
      'unknown',
    ]);
    expect(real.meta.traffic).toBe('real');

    const sim = await service.queue('admin-1', 'all', name, { traffic: 'sim' });
    expect(sim.rows.map((row) => row.caseId)).toEqual(['sim']);
    expect(sim.meta.traffic).toBe('sim');

    const acceptance = await service.queue('admin-1', 'all', name, {
      traffic: 'acceptance',
    });
    expect(acceptance.rows.map((row) => row.caseId)).toEqual(['accept']);
    expect(acceptance.meta.traffic).toBe('acceptance');

    const all = await service.queue('admin-1', 'all', name, { traffic: 'all' });
    expect(all.rows).toHaveLength(5);
    expect(all.meta.traffic).toBe('all');
  });

  it('拒绝目录穿越或非法文件名', async () => {
    await expect(
      service.queue('admin-1', 'all', '../worksheet-2026-11-21.jsonl'),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.queue('admin-1', 'all', 'notes.txt'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('列出所有工作表供选择', async () => {
    await expect(service.listWorksheets()).resolves.toEqual([
      'worksheet-2026-11-21.jsonl',
      'worksheet-smoke-2026-11-21.jsonl',
    ]);
  });

  it('工作表目录不存在时（生产未打包本地工作表）返回空列表而不是 500', async () => {
    (service as any).dir = join(dir, 'missing');

    await expect(service.listWorksheets()).resolves.toEqual([]);
  });

  it('工作表目录不存在时队列回退生产样本，不再返回空态', async () => {
    (service as any).dir = join(dir, 'missing');

    const result = await service.queue('admin-1', 'pending');

    expect(result).toMatchObject({ rows: [], total: 0, done: 0 });
    expect(result.meta.source).toBe('production');
  });

  it('工作表目录不存在时保存返回 404 而不是 500', async () => {
    (service as any).dir = join(dir, 'missing');

    await expect(
      service.save('admin-1', 'prod', 1, {
        correctness: 'solved',
        comment: '',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.aiEvalAnnotation.upsert).not.toHaveBeenCalled();
  });
});

describe('AnnotationQueueService · 落库', () => {
  let dir: string;
  let service: AnnotationQueueService;
  let prisma: ReturnType<typeof createPrisma>;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'annotation-'));
    await writeFile(
      join(dir, 'worksheet-2026-11-21.jsonl'),
      `${worksheetRow('prod', 1, 'sim')}\n`,
    );
    prisma = createPrisma();
    service = new AnnotationQueueService(prisma as any, {
      record: jest.fn().mockResolvedValue(undefined),
    } as any);
    (service as any).dir = dir;
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('保存写库：作用域、用例、轮次、标注者组成唯一键', async () => {
    await service.save('admin-1', 'prod', 1, {
      correctness: 'solved',
      comment: '答得对',
    });

    expect(prisma.aiEvalAnnotation.upsert).toHaveBeenCalledTimes(1);
    const arg = prisma.aiEvalAnnotation.upsert.mock.calls[0][0];
    expect(arg.where.runId_caseId_turn_labelerId).toEqual({
      runId: 'worksheet:worksheet-2026-11-21.jsonl',
      caseId: 'prod',
      turn: 1,
      labelerId: 'admin-1',
    });
    expect(arg.create).toMatchObject({
      correctness: 'solved',
      comment: '答得对',
      source: 'human',
      confidence: null,
      guidelineVersion: expect.any(String),
    });
  });

  it('保存写一条审计，记录目标与 from/to', async () => {
    const record = (service as any).auditLog.record as jest.Mock;
    prisma.aiEvalAnnotation.findUnique.mockResolvedValueOnce({
      correctness: 'unsolved',
    });

    await service.save('admin-1', 'prod', 1, {
      correctness: 'solved',
      comment: '改判',
    });

    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        module: 'ai-eval',
        action: 'annotation-save',
        target: 'prod#1',
        from: 'correctness=unsolved',
        to: 'correctness=solved',
        actorId: 'admin-1',
      }),
    );
  });

  it('保存前校验样本存在，工作表里没有的用例拒绝写入', async () => {
    await expect(
      service.save('admin-1', 'missing', 1, {
        correctness: 'solved',
        comment: '',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.aiEvalAnnotation.upsert).not.toHaveBeenCalled();
  });

  it('两人标注同一用例并存：查询只带自己的标注与预标注', async () => {
    prisma.aiEvalAnnotation.findMany.mockResolvedValue([
      annotationRow({
        labelerId: 'admin-1',
        correctness: 'solved',
        comment: '我判解决',
      }),
      annotationRow({
        id: 'ann-2',
        labelerId: 'admin-2',
        correctness: 'unsolved',
        comment: '我判没解决',
      }),
    ]);

    const result = await service.queue('admin-1', 'all');

    expect(prisma.aiEvalAnnotation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          labelerId: { in: ['admin-1', PRELABEL_LABELER] },
        }),
      }),
    );
    expect(result.rows[0].labels.correctness).toBe('solved');
    expect(result.rows[0].labels.comment).toBe('我判解决');
    expect(result.rows[0].labelerId).toBe('admin-1');
  });

  it('唯一键冲突（并发写同一行）改为更新，不把 500 抛给标注者', async () => {
    prisma.aiEvalAnnotation.upsert.mockRejectedValueOnce({ code: 'P2002' });

    const saved = await service.save('admin-1', 'prod', 1, {
      correctness: 'partial',
      comment: '再写一次',
    });

    expect(prisma.aiEvalAnnotation.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          runId_caseId_turn_labelerId: {
            runId: 'worksheet:worksheet-2026-11-21.jsonl',
            caseId: 'prod',
            turn: 1,
            labelerId: 'admin-1',
          },
        },
      }),
    );
    expect(saved.labels.correctness).toBe('partial');
  });

  it('预标注落库带来源与置信度，人工可区分且修改后仍可追溯', async () => {
    await service.savePrelabel({
      runId: 'worksheet:worksheet-2026-11-21.jsonl',
      caseId: 'prod',
      turn: 1,
      correctness: 'solved',
      confidence: 0.82,
      guidelineVersion: 'annotation-guide-v1',
    });

    const prelabelArg = prisma.aiEvalAnnotation.upsert.mock.calls[0][0];
    expect(prelabelArg.create).toMatchObject({
      labelerId: PRELABEL_LABELER,
      source: 'prelabel',
      confidence: 0.82,
    });

    prisma.aiEvalAnnotation.findMany.mockResolvedValue([
      annotationRow({
        labelerId: PRELABEL_LABELER,
        source: 'prelabel',
        correctness: 'solved',
        confidence: 0.82,
      }),
      annotationRow({
        id: 'ann-human',
        labelerId: 'admin-1',
        source: 'human',
        correctness: 'unsolved',
      }),
    ]);

    const result = await service.queue('admin-1', 'all');
    expect(result.rows[0].labels.correctness).toBe('unsolved');
    expect(result.rows[0].labelSource).toBe('human');
    expect(result.rows[0].prelabel).toMatchObject({
      correctness: 'solved',
      confidence: 0.82,
    });
    expect(result.done).toBe(1);
  });

  it('只有预标注时仍为待标注，并展示预标注来源', async () => {
    prisma.aiEvalAnnotation.findMany.mockResolvedValue([
      annotationRow({
        labelerId: PRELABEL_LABELER,
        source: 'prelabel',
        correctness: 'solved',
        confidence: 0.7,
      }),
    ]);

    const result = await service.queue('admin-1', 'pending');

    expect(result.rows[0].status).toBe('pending');
    expect(result.rows[0].labelSource).toBe('prelabel');
    expect(result.rows[0].confidence).toBe(0.7);
  });

  it('导出 JSONL 兼容离线脚本：保留 caseId/turn 与已删除字段的空位', async () => {
    prisma.aiEvalAnnotation.findMany.mockResolvedValue([
      annotationRow({
        labelerId: 'admin-1',
        correctness: 'solved',
        comment: 'ok',
      }),
    ]);

    const text = await service.exportJsonl('admin-1');
    const line = JSON.parse(text.split('\n')[0]);

    expect(line.caseId).toBe('prod');
    expect(line.turn).toBe(1);
    expect(line.annotator).toBe('admin-1');
    expect(line.labels).toEqual({
      correctness: 'solved',
      helpfulness: null,
      tone_safety: null,
      comment: 'ok',
    });
    expect(line.labelSource).toBe('human');
    expect(line.guidelineVersion).toBe('annotation-guide-v1');
  });
});

function productionConversation(
  id: string,
  overrides: Record<string, any> = {},
) {
  return {
    id,
    handlerId: 'ai',
    aiMetadata: { trafficSource: 'simulation_support_v1' },
    ...overrides,
  };
}

function productionMessage(overrides: Record<string, any>) {
  return {
    id: 'msg-1',
    conversationId: 'conv-1',
    source: 'user',
    content: '你好，我的订单在哪',
    createdAt: new Date('2026-11-29T10:00:00.000Z'),
    triggerMessageId: null,
    meta: null,
    isRecalled: false,
    ...overrides,
  };
}

function demoTurns(conversationId: string, firstUser = '你好，我的订单在哪') {
  return [
    productionMessage({
      id: `${conversationId}-u1`,
      conversationId,
      content: firstUser,
    }),
    productionMessage({
      id: `${conversationId}-a1`,
      conversationId,
      source: 'ai',
      content: '订单已发货',
      createdAt: new Date('2026-11-29T10:01:00.000Z'),
      triggerMessageId: `${conversationId}-u1`,
    }),
  ];
}

describe('AnnotationQueueService · 生产回退', () => {
  let dir: string;
  let service: AnnotationQueueService;
  let prisma: ReturnType<typeof createPrisma>;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'annotation-empty-'));
    prisma = createPrisma();
    service = new AnnotationQueueService(prisma as any, {
      record: jest.fn().mockResolvedValue(undefined),
    } as any);
    (service as any).dir = dir;
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('没有工作表时从生产会话派生样本，行结构与工作表一致', async () => {
    prisma.conversation.findMany.mockResolvedValue([
      productionConversation('conv-1'),
    ]);
    prisma.chatMessage.findMany.mockResolvedValue(demoTurns('conv-1'));

    const result = await service.queue('admin-1', 'all');

    expect(result.meta).toMatchObject({
      source: 'production',
      traffic: 'all',
      sampledConversations: 1,
    });
    expect(result.total).toBe(1);
    expect(result.rows[0]).toMatchObject({
      caseId: 'conv-1',
      turn: 1,
      conversationId: 'conv-1',
      source: 'sim',
      language: 'zh',
      question: '你好，我的订单在哪',
      answer: '订单已发货',
      status: 'pending',
    });
  });

  it('acceptance 流量可单独筛选，行来源标记为 acceptance', async () => {
    prisma.conversation.findMany.mockResolvedValue([
      productionConversation('conv-accept', {
        aiMetadata: { trafficSource: 'e2e_acceptance_v1' },
      }),
    ]);
    prisma.chatMessage.findMany.mockResolvedValue(demoTurns('conv-accept'));

    const acceptance = await service.queue('admin-1', 'all', undefined, {
      traffic: 'acceptance',
    });

    expect(acceptance.meta.traffic).toBe('acceptance');
    expect(acceptance.rows[0]).toMatchObject({
      caseId: 'conv-accept',
      source: 'acceptance',
    });
    expect(prisma.conversation.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          aiMetadata: {
            path: ['trafficSource'],
            equals: 'e2e_acceptance_v1',
          },
        }),
      }),
    );

    prisma.conversation.findMany.mockResolvedValue([]);
    const real = await service.queue('admin-1', 'all', undefined, {
      traffic: 'real',
    });
    expect(real.total).toBe(0);
    const calls = prisma.conversation.findMany.mock.calls;
    const realQuery = calls[calls.length - 1]?.[0];
    expect(realQuery?.where?.AND).toEqual(expect.any(Array));
  });

  it('工作表目录不存在（生产镜像）时同样回退生产', async () => {
    (service as any).dir = join(dir, 'does-not-exist');
    prisma.conversation.findMany.mockResolvedValue([
      productionConversation('conv-1'),
    ]);
    prisma.chatMessage.findMany.mockResolvedValue(demoTurns('conv-1'));

    await expect(service.listWorksheets()).resolves.toEqual([]);
    const result = await service.queue('admin-1', 'all');

    expect(result.meta.source).toBe('production');
    expect(result.total).toBe(1);
  });

  it('同一天重复请求返回同一 caseId/turn 序列', async () => {
    prisma.conversation.findMany.mockResolvedValue(
      ['conv-1', 'conv-2', 'conv-3'].map((id) => productionConversation(id)),
    );
    prisma.chatMessage.findMany.mockResolvedValue([
      ...demoTurns('conv-1', '你好，订单一号'),
      ...demoTurns('conv-2', '你好，订单二号'),
      ...demoTurns('conv-3', '你好，订单三号'),
    ]);

    const first = await service.queue('admin-1', 'all');
    const second = await service.queue('admin-1', 'all');

    const keys = (result: Awaited<ReturnType<typeof service.queue>>) =>
      result.rows.map((row) => `${row.caseId}#${row.turn}`);
    expect(first.total).toBe(3);
    expect(keys(first)).toEqual(keys(second));
  });

  it('空白窗口返回空集与原因，不抛 500', async () => {
    prisma.conversation.findMany.mockResolvedValue([]);

    const result = await service.queue('admin-1', 'all');

    expect(result).toMatchObject({ rows: [], total: 0, done: 0 });
    expect(result.meta.reason).toBe('时间窗口内没有符合条件的会话');
  });

  it('数据库查询失败返回 503 可读消息并记录日志', async () => {
    prisma.conversation.findMany.mockRejectedValue(
      new Error('connect ECONNREFUSED'),
    );

    await expect(service.queue('admin-1', 'all')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('生产保存按会话重派生校验轮次，写入 conversation 作用域', async () => {
    prisma.conversation.findUnique.mockResolvedValue(
      productionConversation('conv-1'),
    );
    prisma.chatMessage.findMany.mockResolvedValue(demoTurns('conv-1'));

    const saved = await service.save('admin-1', 'conv-1', 1, {
      correctness: 'solved',
      comment: '答得对',
    });

    const arg = prisma.aiEvalAnnotation.upsert.mock.calls[0][0];
    expect(arg.where.runId_caseId_turn_labelerId).toEqual({
      runId: 'conversation:conv-1',
      caseId: 'conv-1',
      turn: 1,
      labelerId: 'admin-1',
    });
    expect(saved).toMatchObject({
      caseId: 'conv-1',
      turn: 1,
      conversationId: 'conv-1',
      question: '你好，我的订单在哪',
      status: 'done',
      labelSource: 'human',
    });
  });

  it('保存不存在的轮次返回 404，不写库', async () => {
    prisma.conversation.findUnique.mockResolvedValue(
      productionConversation('conv-1'),
    );
    prisma.chatMessage.findMany.mockResolvedValue(demoTurns('conv-1'));

    await expect(
      service.save('admin-1', 'conv-1', 3, {
        correctness: 'solved',
        comment: '',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.aiEvalAnnotation.upsert).not.toHaveBeenCalled();
  });

  it('生产导出覆盖全部已标注行，不受当前窗口限制', async () => {
    prisma.aiEvalAnnotation.findMany.mockResolvedValue([
      annotationRow({
        runId: 'conversation:conv-1',
        caseId: 'conv-1',
        turn: 1,
        labelerId: 'admin-1',
        correctness: 'solved',
        comment: '答案对',
      }),
      annotationRow({
        id: 'ann-2',
        runId: 'conversation:conv-2',
        caseId: 'conv-2',
        turn: 1,
        labelerId: 'admin-1',
        correctness: 'unsolved',
        comment: '答错',
      }),
    ]);
    prisma.conversation.findMany.mockResolvedValue([
      productionConversation('conv-1'),
      productionConversation('conv-2'),
    ]);
    prisma.chatMessage.findMany.mockResolvedValue([
      ...demoTurns('conv-1', '你好，订单一号'),
      ...demoTurns('conv-2', '你好，订单二号'),
    ]);

    const text = await service.exportJsonl('admin-1');
    const lines = text
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));

    expect(prisma.aiEvalAnnotation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          runId: { startsWith: 'conversation:' },
        }),
      }),
    );
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({
      caseId: 'conv-1',
      turn: 1,
      question: '你好，订单一号',
      labels: { correctness: 'solved', comment: '答案对' },
    });
    expect(lines[1]).toMatchObject({
      caseId: 'conv-2',
      labels: { correctness: 'unsolved', comment: '答错' },
    });
  });
});
