import {
  CLAIM_NOT_EXECUTED_REPLY,
  CLAIM_SEMANTIC_TAG,
  CLAIM_SEMANTIC_TIMEOUT_MS,
  claimPendingConfirmReply,
  classifyCompletionClaimSemantic,
  detectCompletionClaim,
} from './claim-guard';

jest.mock('@api/client/ai-customer/graph/llm-factory', () => ({
  createLlmFromConfig: jest.fn(),
}));

// eslint-disable-next-line @typescript-eslint/no-var-requires
const {
  createLlmFromConfig,
} = require('@api/client/ai-customer/graph/llm-factory');

const config = {
  type: 'online',
  model: 'test-model',
  baseURL: 'http://localhost',
  apiKey: 'test-key',
} as any;

describe('detectCompletionClaim', () => {
  it.each([
    '提现申请已提交',
    '提现申请已提交，预计 1-3 个工作日到账',
    '优惠券已领取',
    '兑换码已兑换',
    '收货地址已删除',
    'Your withdrawal has been submitted',
    'The address has been updated.',
    'The payout has been completed.',
  ])('识别完成语: %s', (text) => {
    expect(detectCompletionClaim(text)).toBe(true);
  });

  it.each([
    '提现需要 1-3 个工作日',
    '请确认：提现确认',
    '请点击上方卡片确认（60 秒内有效）',
    '目前可领取的优惠券如下',
    '这次操作还没有真正完成。请按上方的确认卡片完成确认。',
    // R1/R2/R3 真实知识回答里的状态描述不能触发完成语守卫
    'Pending 状态表示文件已提交，等待审核。',
    '参与抽奖需满足：账号已完成验证（至少 KYC Level 1）。',
    '抽奖完成后，中奖者会收到通知。',
    // P4 清理后的 KB 状态释义原文，不能当成助手宣称已执行
    '- **Pending audit**: the request has been submitted and is waiting for review or processing.',
    '- **Success**: the payout has been completed.',
    '- **No refund**: no refund request has been submitted.',
    '- **Refunding**: a request was submitted and is waiting for review.',
  ])('不误判: %s', (text) => {
    expect(detectCompletionClaim(text)).toBe(false);
  });

  it('空文本不算完成', () => {
    expect(detectCompletionClaim('')).toBe(false);
  });
});

describe('完成语替换文案', () => {
  it('无动作文案不虚构卡片、验证码或业务场景', () => {
    expect(CLAIM_NOT_EXECUTED_REPLY).not.toContain('确认卡片');
    expect(CLAIM_NOT_EXECUTED_REPLY).not.toContain('验证码');
    expect(CLAIM_NOT_EXECUTED_REPLY).not.toContain('提现');
    expect(detectCompletionClaim(CLAIM_NOT_EXECUTED_REPLY)).toBe(false);
  });

  it('待确认且需要 OTP 时指向卡片并提示验证码', () => {
    const reply = claimPendingConfirmReply(true);
    expect(reply).toContain('确认卡片');
    expect(reply).toContain('验证码');
    expect(detectCompletionClaim(reply)).toBe(false);
  });

  it('待确认且无需 OTP 时指向卡片但不提验证码', () => {
    const reply = claimPendingConfirmReply(false);
    expect(reply).toContain('确认卡片');
    expect(reply).not.toContain('验证码');
    expect(reply).not.toContain('提现');
    expect(detectCompletionClaim(reply)).toBe(false);
  });
});

describe('classifyCompletionClaimSemantic', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('无配置 / 缺模型信息 → null 且不调用模型', async () => {
    await expect(
      classifyCompletionClaimSemantic('已经帮你领好了', {} as any),
    ).resolves.toBeNull();
    expect(createLlmFromConfig).not.toHaveBeenCalled();
  });

  it('空文本直接判 false', async () => {
    await expect(classifyCompletionClaimSemantic('   ', config)).resolves.toBe(
      false,
    );
  });

  it('返回合法 JSON 布尔值时解析结果并带 tag', async () => {
    const invoke = jest.fn(async () => ({
      content: '```json\n{"completionClaim": true}\n```',
    }));
    createLlmFromConfig.mockReturnValue({ invoke });

    await expect(
      classifyCompletionClaimSemantic('已经帮你把优惠券领好了', config),
    ).resolves.toBe(true);
    expect(invoke).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({ tags: [CLAIM_SEMANTIC_TAG] }),
    );
  });

  it('模型返回非 JSON / 字段非布尔 → null', async () => {
    createLlmFromConfig.mockReturnValue({
      invoke: jest.fn(async () => ({ content: 'not json' })),
    });
    await expect(
      classifyCompletionClaimSemantic('已经帮你领好了', config),
    ).resolves.toBeNull();

    createLlmFromConfig.mockReturnValue({
      invoke: jest.fn(async () => ({
        content: '{"completionClaim":"yes"}',
      })),
    });
    await expect(
      classifyCompletionClaimSemantic('已经帮你领好了', config),
    ).resolves.toBeNull();
  });

  it('模型调用抛错 → null，不抛出', async () => {
    createLlmFromConfig.mockReturnValue({
      invoke: jest.fn(async () => {
        throw new Error('network down');
      }),
    });
    await expect(
      classifyCompletionClaimSemantic('已经帮你领好了', config),
    ).resolves.toBeNull();
  });

  it('模型超时 → null', async () => {
    jest.useFakeTimers();
    try {
      createLlmFromConfig.mockReturnValue({
        invoke: jest.fn(() => new Promise(() => {})),
      });
      const pending = classifyCompletionClaimSemantic('已经帮你领好了', config);
      await jest.advanceTimersByTimeAsync(CLAIM_SEMANTIC_TIMEOUT_MS + 10);
      await expect(pending).resolves.toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
});
