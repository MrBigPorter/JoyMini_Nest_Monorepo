import { PaymentChannelService } from './payment-channel.service';

describe('PaymentChannelService.getClientConfig', () => {
  it('select 里必须包含 feeRate，否则 AI 只看到固定费、把费率说成 0%', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const service = new PaymentChannelService({
      paymentChannel: { findMany },
    } as any);

    await service.getClientConfig(2);

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { type: 2, status: 1 },
        select: expect.objectContaining({
          feeFixed: true,
          feeRate: true,
        }),
      }),
    );
  });
});
