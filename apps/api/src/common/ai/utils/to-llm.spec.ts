import { ClaimableCouponResponseDto } from '@api/client/coupon/dto/claimable-coupon-response.dto';
import { PaymentConfigItemDto } from '@api/client/payment-channel/dto/payment-channel.dto';
import { toLLM } from './to-llm';

describe('toLLM · 金额币种', () => {
  it('amount 字段使用 ₱（项目币种 PHP），不是 ¥', () => {
    const dto = {
      couponId: 'c1',
      couponName: 'Big Spender',
      couponType: 1,
      discountValue: '200.00',
      minPurchase: '1000.00',
      totalQuantity: 10000,
      issuedQuantity: 1,
      progress: '1',
      canClaim: true,
      hasReachedLimit: false,
    };

    const result = toLLM(dto, ClaimableCouponResponseDto, 'en');

    expect(result['Discount Value']).toBe('₱200.00');
    expect(result['Min Purchase']).toBe('₱1000.00');
  });
});

describe('toLLM · 费率百分比', () => {
  const channel = {
    id: 1,
    code: 'GCASH',
    name: 'GCash',
    icon: '',
    minAmount: '50',
    maxAmount: '50000',
    fixedAmounts: [100],
    fee: '5',
    feeRate: '0.0080',
    isCustom: true,
  };

  it('percent 字段把小数转成百分比，避免模型丢掉单位', () => {
    const result = toLLM(
      { ...channel },
      PaymentConfigItemDto,
      'zh',
    );

    expect(result['手续费率']).toBe('0.8%');
    expect(result['手续费']).toBe('₱5');
    expect(result['最小金额']).toBe('₱50');
  });

  it('percent 字段为 0 时输出 0%，非数值保持原样', () => {
    const zero = toLLM({ ...channel, feeRate: '0' }, PaymentConfigItemDto, 'zh');
    expect(zero['手续费率']).toBe('0%');

    const raw = toLLM(
      { ...channel, feeRate: 'per transaction' },
      PaymentConfigItemDto,
      'zh',
    );
    expect(raw['手续费率']).toBe('per transaction');
  });
});
