import { createOrderTools } from './order-tools';
import { runWithContext } from '@api/common/logger/trace-context';

/**
 * 锁住订单工具的身份边界：模型传的 userId 一律忽略，
 * 实际查询身份只来自请求上下文；无上下文时 fail-closed。
 */
describe('order-tools 身份边界', () => {
  let orderService: {
    listOrders: jest.Mock;
    getOrderDetail: jest.Mock;
    previewCheckout: jest.Mock;
    getPromotionContext: jest.Mock;
  };
  let tools: ReturnType<typeof createOrderTools>;

  const getTool = (name: string) => {
    const found = tools.find((t) => t.tool.name === name);
    if (!found) throw new Error(`tool ${name} not found`);
    return found.tool;
  };

  beforeEach(() => {
    orderService = {
      listOrders: jest.fn().mockResolvedValue({
        list: [],
        total: 0,
        page: 1,
        pageSize: 10,
      }),
      getOrderDetail: jest.fn().mockResolvedValue({ id: 'order-1' }),
      previewCheckout: jest.fn().mockResolvedValue({
        selected: 'coupon',
        originalAmount: '100',
        couponAmount: '20',
        coinAmount: '10',
        finalAmount: '70',
        unappliedReasons: [],
      }),
      getPromotionContext: jest.fn().mockResolvedValue({
        unusedCouponCount: 0,
        coinBalance: '0',
        policy: {
          maxCouponsPerCheckout: 1,
          flashSaleAndCoupon: 'mutually_exclusive_best_deal',
          tieBreaker: 'flash_sale',
          couponAndCoins: 'stackable',
          calculationOrder: ['base_price', 'flash_sale_or_coupon', 'coins'],
          rules: ['At most one coupon can be used per checkout.'],
        },
      }),
    };
    tools = createOrderTools(orderService as any);
  });

  it('订单列表使用请求上下文身份，忽略模型伪造的 userId', async () => {
    await runWithContext({ userId: 'user-A' }, () =>
      getTool('getUserOrders').invoke({
        status: 'all',
        userId: 'user-B',
      } as any),
    );

    expect(orderService.listOrders).toHaveBeenCalledWith('user-A', {
      status: 'all',
      page: 1,
      pageSize: 10,
    });
  });

  it('订单详情使用请求上下文身份，忽略模型伪造的 userId', async () => {
    await runWithContext({ userId: 'user-A' }, () =>
      getTool('getOrderInfo').invoke({
        orderId: 'order-1',
        userId: 'user-B',
      } as any),
    );

    expect(orderService.getOrderDetail).toHaveBeenCalledWith(
      'user-A',
      'order-1',
    );
  });

  it('previewCheckout 有券时使用请求上下文身份并返回预览结果', async () => {
    const raw = await runWithContext({ userId: 'user-A' }, () =>
      getTool('previewCheckout').invoke({
        treasureId: 't1',
        couponId: 'uc1',
        paymentMethod: 2,
        userId: 'user-B',
      } as any),
    );

    expect(orderService.previewCheckout).toHaveBeenCalledWith('user-A', {
      treasureId: 't1',
      entries: 1,
      couponId: 'uc1',
      flashSaleProductId: undefined,
      paymentMethod: 2,
      isGroup: true,
    });
    expect(JSON.parse(raw as string)).toEqual({
      ok: true,
      data: {
        mode: 'preview',
        readOnly: true,
        selected: 'coupon',
        originalAmount: '100.00',
        couponAmount: '20.00',
        coinAmount: '10.00',
        finalAmount: '70.00',
        unappliedReasons: [],
      },
    });
  });

  it('previewCheckout 无券无商品时返回策略与用户状态', async () => {
    const raw = await runWithContext({ userId: 'user-A' }, () =>
      getTool('previewCheckout').invoke({} as any),
    );

    expect(orderService.previewCheckout).not.toHaveBeenCalled();
    expect(orderService.getPromotionContext).toHaveBeenCalledWith('user-A');
    const parsed = JSON.parse(raw as string);
    expect(parsed.ok).toBe(true);
    expect(parsed.data.mode).toBe('policy');
    expect(parsed.data.userState).toEqual({
      unusedCouponCount: 0,
      coinBalance: '0.00',
    });
    expect(parsed.data.policy.maxCouponsPerCheckout).toBe(1);
  });

  it('previewCheckout 工具失败时返回结构化失败', async () => {
    orderService.previewCheckout.mockRejectedValueOnce(
      new Error('treasure not available for purchase'),
    );

    const raw = await runWithContext({ userId: 'user-A' }, () =>
      getTool('previewCheckout').invoke({ treasureId: 't1' } as any),
    );

    expect(JSON.parse(raw as string)).toEqual({
      ok: false,
      error: 'Failed to preview checkout: treasure not available for purchase',
    });
  });

  it('previewCheckout 没有请求上下文时 fail-closed', async () => {
    const raw = await getTool('previewCheckout').invoke({
      treasureId: 't1',
    } as any);

    expect(JSON.parse(raw as string)).toEqual({
      ok: false,
      error: 'Missing request user context',
    });
    expect(orderService.previewCheckout).not.toHaveBeenCalled();
    expect(orderService.getPromotionContext).not.toHaveBeenCalled();
  });

  it('没有请求上下文时两个工具都 fail-closed', async () => {
    const listRaw = await getTool('getUserOrders').invoke({
      status: 'all',
    } as any);
    const detailRaw = await getTool('getOrderInfo').invoke({
      orderId: 'order-1',
    } as any);

    for (const raw of [listRaw, detailRaw]) {
      expect(JSON.parse(raw as string)).toEqual({
        ok: false,
        error: 'Missing request user context',
      });
    }
    expect(orderService.listOrders).not.toHaveBeenCalled();
    expect(orderService.getOrderDetail).not.toHaveBeenCalled();
  });
});
