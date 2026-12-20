import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateCouponDto } from './create-coupon.dto';

function toDto(overrides: Record<string, unknown> = {}) {
  return plainToInstance(CreateCouponDto, {
    couponName: 'Test Coupon',
    couponType: 1,
    discountType: 1,
    discountValue: '10.00',
    minPurchase: '0',
    issueType: 2,
    totalQuantity: 100,
    perUserLimit: 1,
    validType: 2,
    validDays: 7,
    ...overrides,
  });
}

async function perUserLimitErrors(overrides: Record<string, unknown> = {}) {
  const errors = await validate(toDto(overrides));
  return errors.filter((e) => e.property === 'perUserLimit');
}

describe('CreateCouponDto.perUserLimit', () => {
  it('perUserLimit = -1（不限领）通过校验', async () => {
    expect(await perUserLimitErrors({ perUserLimit: -1 })).toHaveLength(0);
  });

  it('perUserLimit = 1（正常限领）通过校验', async () => {
    expect(await perUserLimitErrors({ perUserLimit: 1 })).toHaveLength(0);
  });

  it('perUserLimit < -1 拒绝', async () => {
    expect(await perUserLimitErrors({ perUserLimit: -2 })).toHaveLength(1);
  });
});
