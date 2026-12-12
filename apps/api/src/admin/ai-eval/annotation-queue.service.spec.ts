import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AnnotationQueueService,
  PRELABEL_LABELER,
} from './annotation-queue.service';

const env = process.env as Record<string, string | undefined>;

function annotationRow(overrides: Record<string, any>) {
  return {
    id: 'ann-1',
    targetType: 'conversation',
    runId: null,
    caseId: null,
    conversationId: 'conv-1',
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
      delete: jest.fn().mockResolvedValue(annotationRow({})),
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

function makeService(prisma: ReturnType<typeof createPrisma>) {
  return new AnnotationQueueService(prisma as any, {
    record: jest.fn().mockResolvedValue(undefined),
  } as any);
}

describe('AnnotationQueueService · 队列只读数据库', () => {
  let dir: string;
  let service: AnnotationQueueService;
  let prisma: ReturnType<typeof createPrisma>;
  const originalEnv = {
    NODE_ENV: env.NODE_ENV,
    EVAL_ANNOTATION_DIR: env.EVAL_ANNOTATION_DIR,
    EVAL_ANNOTATION_WORKSHEET: env.EVAL_ANNOTATION_WORKSHEET,
  };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'annotation-'));
    prisma = createPrisma();
    service = makeService(prisma);
  });

  afterEach(async () => {
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete env[key];
      else env[key] = value;
    }
    await rm(dir, { recursive: true, force: true });
  });

  it('本地存在旧工作表与旧环境变量时，队列仍只返回数据库会话', async () => {
    await writeFile(
      join(dir, 'worksheet-2026-11-21.jsonl'),
      `${JSON.stringify({
        caseId: 'worksheet-only',
        conversationId: 'conv-worksheet',
        turn: 1,
        question: '工作表问题',
        answer: '工作表回答',
      })}\n`,
    );
    env.EVAL_ANNOTATION_DIR = dir;
    env.EVAL_ANNOTATION_WORKSHEET = 'worksheet-2026-11-21.jsonl';
    prisma.conversation.findMany.mockResolvedValue([
      productionConversation('conv-db'),
    ]);
    prisma.chatMessage.findMany.mockResolvedValue(
      demoTurns('conv-db', '数据库里的问题'),
    );

    const result = await service.queue('admin-1', 'all');

    expect(result.meta.source).toBe('production');
    expect(result.rows.map((row) => row.caseId)).toEqual(['conv-db']);
    expect(result.rows[0].question).toBe('数据库里的问题');
  });

  it('工具目录与工作表都不存在时仍返回 200 与数据库样本', async () => {
    env.EVAL_ANNOTATION_DIR = join(dir, 'missing');
    env.EVAL_ANNOTATION_WORKSHEET = join(dir, 'missing.jsonl');
    prisma.conversation.findMany.mockResolvedValue([
      productionConversation('conv-1'),
    ]);
    prisma.chatMessage.findMany.mockResolvedValue(demoTurns('conv-1'));

    const result = await service.queue('admin-1', 'all');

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

  it('非生产环境默认 all，不附加流量过滤', async () => {
    env.NODE_ENV = 'development';
    prisma.conversation.findMany.mockResolvedValue([
      productionConversation('conv-1'),
    ]);
    prisma.chatMessage.findMany.mockResolvedValue(demoTurns('conv-1'));

    const result = await service.queue('admin-1', 'all');

    expect(result.meta.traffic).toBe('all');
    const query = prisma.conversation.findMany.mock.calls[0][0];
    expect(query.where.AND).toBeUndefined();
  });

  it('生产环境默认只取 real，显式选择后才放宽', async () => {
    env.NODE_ENV = 'production';
    prisma.conversation.findMany.mockResolvedValue([]);

    const result = await service.queue('admin-1', 'all');

    expect(result.meta.traffic).toBe('real');
    const query = prisma.conversation.findMany.mock.calls[0][0];
    expect(query.where.AND).toEqual(expect.any(Array));
  });

  it('acceptance 流量显式筛选，行来源标记为 acceptance', async () => {
    prisma.conversation.findMany.mockResolvedValue([
      productionConversation('conv-accept', {
        aiMetadata: { trafficSource: 'e2e_acceptance_v1' },
      }),
    ]);
    prisma.chatMessage.findMany.mockResolvedValue(demoTurns('conv-accept'));

    const acceptance = await service.queue('admin-1', 'all', {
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
});

describe('AnnotationQueueService · 标签合并与落库', () => {
  let service: AnnotationQueueService;
  let prisma: ReturnType<typeof createPrisma>;

  beforeEach(() => {
    prisma = createPrisma();
    service = makeService(prisma);
  });

  it('保存写库：会话目标、轮次、标注者组成唯一键，不再写 worksheet 字段', async () => {
    prisma.conversation.findUnique.mockResolvedValue(
      productionConversation('conv-1'),
    );
    prisma.chatMessage.findMany.mockResolvedValue(demoTurns('conv-1'));

    await service.save('admin-1', 'conv-1', 1, {
      correctness: 'solved',
      comment: '答得对',
    });

    expect(prisma.aiEvalAnnotation.upsert).toHaveBeenCalledTimes(1);
    const arg = prisma.aiEvalAnnotation.upsert.mock.calls[0][0];
    expect(arg.where.targetType_conversationId_turn_labelerId).toEqual({
      targetType: 'conversation',
      conversationId: 'conv-1',
      turn: 1,
      labelerId: 'admin-1',
    });
    expect(arg.create).toMatchObject({
      targetType: 'conversation',
      conversationId: 'conv-1',
      runId: null,
      caseId: null,
      correctness: 'solved',
      comment: '答得对',
      source: 'human',
      confidence: null,
      guidelineVersion: expect.any(String),
    });
  });

  it('重复提交同一目标与轮次仍走同一唯一键，幂等不新增行', async () => {
    prisma.conversation.findUnique.mockResolvedValue(
      productionConversation('conv-1'),
    );
    prisma.chatMessage.findMany.mockResolvedValue(demoTurns('conv-1'));

    await service.save('admin-1', 'conv-1', 1, {
      correctness: 'solved',
      comment: '',
    });
    await service.save('admin-1', 'conv-1', 1, {
      correctness: 'solved',
      comment: '',
    });

    const keys = prisma.aiEvalAnnotation.upsert.mock.calls.map(
      ([arg]) => arg.where.targetType_conversationId_turn_labelerId,
    );
    expect(keys).toEqual([
      {
        targetType: 'conversation',
        conversationId: 'conv-1',
        turn: 1,
        labelerId: 'admin-1',
      },
      {
        targetType: 'conversation',
        conversationId: 'conv-1',
        turn: 1,
        labelerId: 'admin-1',
      },
    ]);
  });

  it('清空标签 = 撤销标注：删除该行而不是写空值', async () => {
    prisma.conversation.findUnique.mockResolvedValue(
      productionConversation('conv-1'),
    );
    prisma.chatMessage.findMany.mockResolvedValue(demoTurns('conv-1'));
    prisma.aiEvalAnnotation.findUnique.mockResolvedValue(
      annotationRow({ correctness: 'solved' }),
    );

    const row = await service.save('admin-1', 'conv-1', 1, {
      correctness: null,
      comment: '',
    });

    expect(prisma.aiEvalAnnotation.delete).toHaveBeenCalledWith({
      where: {
        targetType_conversationId_turn_labelerId: {
          targetType: 'conversation',
          conversationId: 'conv-1',
          turn: 1,
          labelerId: 'admin-1',
        },
      },
    });
    expect(prisma.aiEvalAnnotation.upsert).not.toHaveBeenCalled();
    expect(row.status).toBe('pending');
  });

  it('保存写一条审计，记录目标与 from/to', async () => {
    const record = (service as any).auditLog.record as jest.Mock;
    prisma.conversation.findUnique.mockResolvedValue(
      productionConversation('conv-1'),
    );
    prisma.chatMessage.findMany.mockResolvedValue(demoTurns('conv-1'));
    prisma.aiEvalAnnotation.findUnique.mockResolvedValueOnce({
      correctness: 'unsolved',
    });

    await service.save('admin-1', 'conv-1', 1, {
      correctness: 'solved',
      comment: '改判',
    });

    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        module: 'ai-eval',
        action: 'annotation-save',
        target: 'conv-1#1',
        from: 'correctness=unsolved',
        to: 'correctness=solved',
        actorId: 'admin-1',
      }),
    );
  });

  it('保存前校验会话轮次存在，不存在的用例拒绝写入', async () => {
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

  it('保存不存在的会话返回 404，不写库', async () => {
    prisma.conversation.findUnique.mockResolvedValue(null);

    await expect(
      service.save('admin-1', 'missing', 1, {
        correctness: 'solved',
        comment: '',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.aiEvalAnnotation.upsert).not.toHaveBeenCalled();
  });

  it('两人标注同一用例并存：查询只带自己的标注与预标注', async () => {
    prisma.conversation.findMany.mockResolvedValue([
      productionConversation('conv-1'),
    ]);
    prisma.chatMessage.findMany.mockResolvedValue(demoTurns('conv-1'));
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
          targetType: 'conversation',
          conversationId: { in: ['conv-1'] },
          labelerId: { in: ['admin-1', PRELABEL_LABELER] },
        }),
      }),
    );
    expect(result.rows[0].labels.correctness).toBe('solved');
    expect(result.rows[0].labels.comment).toBe('我判解决');
    expect(result.rows[0].labelerId).toBe('admin-1');
  });

  it('两名管理员标注同一会话各自成行，唯一键包含标注者', async () => {
    prisma.conversation.findUnique.mockResolvedValue(
      productionConversation('conv-1'),
    );
    prisma.chatMessage.findMany.mockResolvedValue(demoTurns('conv-1'));

    await service.save('admin-1', 'conv-1', 1, {
      correctness: 'solved',
      comment: '',
    });
    await service.save('admin-2', 'conv-1', 1, {
      correctness: 'unsolved',
      comment: '',
    });

    const labelers = prisma.aiEvalAnnotation.upsert.mock.calls.map(
      ([arg]) => arg.where.targetType_conversationId_turn_labelerId.labelerId,
    );
    expect(labelers).toEqual(['admin-1', 'admin-2']);
  });

  it('唯一键冲突（并发写同一行）改为更新，不把 500 抛给标注者', async () => {
    prisma.conversation.findUnique.mockResolvedValue(
      productionConversation('conv-1'),
    );
    prisma.chatMessage.findMany.mockResolvedValue(demoTurns('conv-1'));
    prisma.aiEvalAnnotation.upsert.mockRejectedValueOnce({ code: 'P2002' });

    const saved = await service.save('admin-1', 'conv-1', 1, {
      correctness: 'partial',
      comment: '再写一次',
    });

    expect(prisma.aiEvalAnnotation.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          targetType_conversationId_turn_labelerId: {
            targetType: 'conversation',
            conversationId: 'conv-1',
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
      runId: 'run-1',
      caseId: 'case-1',
      turn: 0,
      correctness: 'solved',
      confidence: 0.82,
      guidelineVersion: 'annotation-guide-v1',
    });

    const prelabelArg = prisma.aiEvalAnnotation.upsert.mock.calls[0][0];
    expect(prelabelArg.where.runId_caseId_turn_labelerId).toEqual({
      runId: 'run-1',
      caseId: 'case-1',
      turn: 0,
      labelerId: PRELABEL_LABELER,
    });
    expect(prelabelArg.create).toMatchObject({
      targetType: 'run_case',
      runId: 'run-1',
      caseId: 'case-1',
      conversationId: null,
      labelerId: PRELABEL_LABELER,
      source: 'prelabel',
      confidence: 0.82,
    });

    prisma.conversation.findMany.mockResolvedValue([
      productionConversation('conv-1'),
    ]);
    prisma.chatMessage.findMany.mockResolvedValue(demoTurns('conv-1'));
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
    prisma.conversation.findMany.mockResolvedValue([
      productionConversation('conv-1'),
    ]);
    prisma.chatMessage.findMany.mockResolvedValue(demoTurns('conv-1'));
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
    prisma.conversation.findMany.mockResolvedValue([
      productionConversation('conv-1'),
    ]);
    prisma.chatMessage.findMany.mockResolvedValue(demoTurns('conv-1'));

    const text = await service.exportJsonl('admin-1');
    const line = JSON.parse(text.split('\n')[0]);

    expect(line.caseId).toBe('conv-1');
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

  it('导出覆盖全部已标注行，不受当前窗口限制', async () => {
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
        conversationId: 'conv-2',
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
          targetType: 'conversation',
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
