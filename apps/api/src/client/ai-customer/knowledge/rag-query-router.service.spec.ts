import {
  classifyQuery,
  extractAnchorTokens,
  hasBroadPhrase,
  hasSpecificMarker,
  RagQueryRouterService,
  RouterCatalogDocument,
} from './rag-query-router.service';

const catalog: RouterCatalogDocument[] = [
  {
    documentId: 'platform-rules',
    title: 'Platform Rules',
    keywords: ['rules', 'policy'],
    headings: [
      'Prohibited Items',
      'Account Suspension',
      'Grounds for Suspension',
      'Suspension Process',
      'How to Appeal',
    ],
  },
  {
    documentId: 'coupon-rules',
    title: 'Coupon Rules',
    keywords: ['coupon', 'discount'],
    headings: ['Coupon Types', 'Usage Limits', 'Expiration'],
  },
  {
    documentId: 'shipping-policy',
    title: 'Shipping Policy',
    keywords: ['shipping', 'delivery'],
    headings: ['Delivery Time', 'Shipping Fees', 'Remote Areas'],
  },
  {
    documentId: 'platform-rules-zh',
    title: '平台规则',
    keywords: ['规则', '政策'],
    headings: ['违禁商品', '账号封禁', '申诉流程'],
  },
];

describe('rag query router — signals', () => {
  it('识别具体问题标记', () => {
    expect(hasSpecificMarker('magkano ang shipping?')).toBe(true);
    expect(hasSpecificMarker('how much is the shipping fee?')).toBe(true);
    expect(hasSpecificMarker('when will my order arrive?')).toBe(true);
    expect(hasSpecificMarker('kailan darating ang order ko?')).toBe(true);
    expect(hasSpecificMarker('how to appeal an account suspension?')).toBe(
      true,
    );
    expect(hasSpecificMarker('运费多少钱？')).toBe(true);
    expect(hasSpecificMarker('order 123456789 status')).toBe(true);
    expect(hasSpecificMarker('SKU-AB12345 refund please')).toBe(true);
    expect(hasSpecificMarker('tell me about platform rules')).toBe(false);
  });

  it('识别中英菲三种泛问法', () => {
    expect(hasBroadPhrase('what are the platform rules?')).toBe(true);
    expect(hasBroadPhrase('explain all policies please')).toBe(true);
    expect(hasBroadPhrase('ano ang rules ng platform?')).toBe(true);
    expect(hasBroadPhrase('ano ang mga patakaran ng platform?')).toBe(true);
    expect(hasBroadPhrase('平台有哪些规则？')).toBe(true);
    expect(hasBroadPhrase('how much is shipping?')).toBe(false);
    expect(hasBroadPhrase('my order is late')).toBe(false);
  });

  it('锚点词排除停用词并拆分 CJK 二元组', () => {
    expect(extractAnchorTokens('ano ang rules ng platform?')).toEqual([
      'platform',
    ]);
    expect(extractAnchorTokens('平台有哪些规则')).toEqual(
      expect.arrayContaining(['平台', '规则']),
    );
    expect(extractAnchorTokens('what are the rules?')).toEqual([]);
  });
});

describe('rag query router — classifyQuery', () => {
  it('空问题默认 specific', () => {
    expect(classifyQuery('   ', catalog).mode).toBe('specific');
    expect(classifyQuery('   ', catalog).reason).toBe('empty_query');
  });

  it('具体标记优先于泛问法', () => {
    const result = classifyQuery('what are the rules, magkano ang shipping?', catalog);
    expect(result.mode).toBe('specific');
    expect(result.reason).toBe('specific_marker');
  });

  it('菲语泛问命中文档标题 → broad 且锁定文档', () => {
    const result = classifyQuery('ano ang rules ng platform?', catalog);
    expect(result.mode).toBe('broad');
    expect(result.targetDocumentId).toBe('platform-rules');
    expect(result.signals).toContain('title_anchor');
  });

  it('菲语泛问指向优惠券时只命中 coupon-rules', () => {
    const result = classifyQuery('ano ang rules ng coupon?', catalog);
    expect(result.mode).toBe('broad');
    expect(result.targetDocumentId).toBe('coupon-rules');
  });

  it('没有锚点的泛问退回 specific', () => {
    const result = classifyQuery('what are the rules?', catalog);
    expect(result.mode).toBe('specific');
    expect(result.reason).toBe('no_anchor_token');
  });

  it('锚点在目录里不存在时退回 specific', () => {
    const result = classifyQuery('ano ang rules ng weather?', catalog);
    expect(result.mode).toBe('specific');
    expect(result.reason).toBe('no_anchor');
  });

  it('命中多个 H2 时判 broad', () => {
    const result = classifyQuery('what are the suspension rules?', catalog);
    expect(result.mode).toBe('broad');
    expect(result.targetDocumentId).toBe('platform-rules');
    expect(result.reason).toBe('multi_section');
  });

  it('泛问 + 单一 heading 锚点更具体 → specific', () => {
    const result = classifyQuery(
      'what are the platform rules about prohibited items?',
      catalog,
    );
    expect(result.mode).toBe('specific');
    expect(result.reason).toBe('heading_anchor');
  });

  it('标题词在 heading 里重复时不算 aspect 锚点', () => {
    const result = classifyQuery('what are the rules for shipping fees?', catalog);
    expect(result.mode).toBe('specific');
    expect(result.reason).toBe('heading_anchor');
  });

  it('只命中单一 heading（远程地区）→ specific', () => {
    const result = classifyQuery(
      'what are the rules for remote areas?',
      catalog,
    );
    expect(result.mode).toBe('specific');
    expect(result.reason).toBe('heading_anchor');
  });

  it('中文泛问命中中文标题 → broad', () => {
    const result = classifyQuery('平台有哪些规则？', catalog);
    expect(result.mode).toBe('broad');
    expect(result.targetDocumentId).toBe('platform-rules-zh');
  });

  it('中文具体问法（多少钱）→ specific', () => {
    expect(classifyQuery('运费多少钱？', catalog).mode).toBe('specific');
    expect(classifyQuery('怎么申请退款', catalog).mode).toBe('specific');
  });

  it('英文泛问命中标题 → broad', () => {
    const result = classifyQuery('explain the platform rules', catalog);
    expect(result.mode).toBe('broad');
    expect(result.targetDocumentId).toBe('platform-rules');
  });

  it('与知识无关的具体问题不进 broad', () => {
    expect(classifyQuery('how do I track my order?', catalog).mode).toBe(
      'specific',
    );
    expect(classifyQuery('order 123456789 status', catalog).mode).toBe(
      'specific',
    );
  });

  it('多篇文档都有标题锚点时选信号最强的', () => {
    const result = classifyQuery('what are the platform and coupon rules?', catalog);
    expect(result.mode).toBe('broad');
    expect(result.targetDocumentId).toBe('platform-rules');
  });
});

describe('rag query router — service degradation', () => {
  it('目录查询失败时退回 specific 并给出原因', async () => {
    const prisma = { $queryRawUnsafe: jest.fn().mockRejectedValue(new Error('db down')) };
    const service = new RagQueryRouterService(prisma as any);

    const result = await service.route('ano ang rules ng platform?', 'global');

    expect(result.mode).toBe('specific');
    expect(result.reason).toBe('catalog_unavailable');
  });

  it('目录缓存 60 秒内只查一次库', async () => {
    const prisma = {
      $queryRawUnsafe: jest.fn().mockResolvedValue([
        { document_id: 'coupon-rules', title: 'Coupon Rules', keywords: '{coupon}', heading_title: 'Usage Limits' },
      ]),
    };
    const service = new RagQueryRouterService(prisma as any);

    const first = await service.route('ano ang rules ng coupon?');
    const second = await service.route('ano ang rules ng coupon?');

    expect(first.mode).toBe('broad');
    expect(second.mode).toBe('broad');
    expect(prisma.$queryRawUnsafe).toHaveBeenCalledTimes(1);
  });
});
