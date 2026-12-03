import { ConversationType, Prisma } from '@prisma/client';
import {
  AI_CONVERSATION_TYPES,
  NOT_SIMULATION_TRAFFIC,
  handoffDenominatorWhere,
  handoffNumeratorWhere,
  ratioOrNull,
} from './handoff-rate';

describe('handoff-rate', () => {
  const range = {
    gte: new Date('2026-12-01T00:00:00.000Z'),
    lte: new Date('2026-12-01T23:59:59.999Z'),
  };

  it('分子要求 transferredAt 落在窗口内且存在 transferReason', () => {
    expect(handoffNumeratorWhere(range)).toEqual({
      type: AI_CONVERSATION_TYPES,
      transferredAt: range,
      transferReason: { not: null },
    });
  });

  it('分母包含窗口内创建或窗口内转人工的会话，避免率大于 1', () => {
    expect(handoffDenominatorWhere(range)).toEqual({
      type: AI_CONVERSATION_TYPES,
      OR: [{ createdAt: range }, { transferredAt: range }],
    });
  });

  it('附加过滤条件不会丢掉分母的窗口 OR', () => {
    expect(handoffDenominatorWhere(range, NOT_SIMULATION_TRAFFIC)).toEqual({
      AND: [
        {
          type: AI_CONVERSATION_TYPES,
          OR: [{ createdAt: range }, { transferredAt: range }],
        },
        NOT_SIMULATION_TRAFFIC,
      ],
    });
  });

  it('分母为 0 时返回 null 而不是 0', () => {
    expect(ratioOrNull(0, 0)).toBeNull();
    expect(ratioOrNull(1, 3)).toBe(0.333);
    expect(ratioOrNull(3, 3)).toBe(1);
  });

  it('模拟流量排除同时覆盖 NULL 元数据与显式非模拟值', () => {
    expect(NOT_SIMULATION_TRAFFIC).toEqual({
      OR: [
        { aiMetadata: { equals: Prisma.AnyNull } },
        {
          NOT: {
            aiMetadata: {
              path: ['trafficSource'],
              equals: 'simulation_support_v1',
            },
          },
        },
      ],
    });
  });

  it('AI 会话类型只包含 SUPPORT 与 AI', () => {
    expect(AI_CONVERSATION_TYPES).toEqual({
      in: [ConversationType.SUPPORT, ConversationType.AI],
    });
  });
});
