import { PaymentMethod, REFUND_STATUS, ORDER_STATUS } from '@lucky/shared';
import { OrderService } from './order.service';

function build(order: Record<string, any>) {
  const update = jest.fn(async ({ data }: any) => ({ ...order, ...data }));
  const prisma: any = {
    order: {
      findUnique: jest.fn(async () => order),
      update,
    },
    $transaction: jest.fn(async (fn: (tx: any) => unknown) =>
      fn({ order: { update } }),
    ),
  };
  const walletService: any = {
    creditCash: jest.fn(async () => ({})),
    creditCoin: jest.fn(async () => ({})),
  };

  return {
    service: new OrderService(prisma, walletService),
    update,
    walletService,
  };
}

const baseOrder = {
  orderId: 'order-1',
  orderNo: 'ORD-1',
  userId: 'user-1',
  finalAmount: 100,
  coinUsed: 20,
  refundStatus: REFUND_STATUS.REFUNDING,
};

describe('OrderService.approveRefundByAdmin', () => {
  it('refunds wallet cash and coins for non-balance paymentMethod orders', async () => {
    const { service, update, walletService } = build({
      ...baseOrder,
      paymentMethod: PaymentMethod.XENDIT,
    });

    const result = await service.approveRefundByAdmin('admin-1', 'order-1');

    expect(walletService.creditCash).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        amount: 100,
        related: { id: 'order-1', type: 'ORDER' },
      }),
      expect.any(Object),
    );
    expect(walletService.creditCoin).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        coins: 20,
        related: { id: 'order-1', type: 'ORDER' },
      }),
      expect.any(Object),
    );
    expect(update).toHaveBeenCalledWith({
      where: { orderId: 'order-1' },
      data: expect.objectContaining({
        orderStatus: ORDER_STATUS.REFUNDED,
        refundStatus: REFUND_STATUS.REFUNDED,
        refundAuditedBy: 'admin-1',
        refundAmount: 100,
      }),
    });
    expect(result).toEqual(
      expect.objectContaining({
        orderStatus: ORDER_STATUS.REFUNDED,
        refundStatus: REFUND_STATUS.REFUNDED,
      }),
    );
  });

  it('still refunds wallet cash and coins when paymentMethod is balance or missing', async () => {
    for (const paymentMethod of [PaymentMethod.BALANCE, null]) {
      const { service, update, walletService } = build({
        ...baseOrder,
        paymentMethod,
      });

      await service.approveRefundByAdmin('admin-1', 'order-1');

      expect(walletService.creditCash).toHaveBeenCalledTimes(1);
      expect(walletService.creditCoin).toHaveBeenCalledTimes(1);
      expect(update).toHaveBeenCalledTimes(1);
    }
  });
});
