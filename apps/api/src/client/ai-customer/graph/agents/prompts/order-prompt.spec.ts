import { ORDER_STATUS_LABEL, REFUND_STATUS_LABEL } from '@lucky/shared';
import { orderPromptConfig } from './order-prompt';

describe('订单提示词字段与售后边界', () => {
  const text = JSON.stringify(orderPromptConfig);

  it('只引用订单工具实际返回的字段', () => {
    expect(text).toContain('orderNo');
    expect(text).toContain('finalAmount');
    expect(text).toContain('orderStatus');
    expect(text).toContain('payStatus');
    expect(text).toContain('refundStatus');
    expect(text).toContain('treasure');
    expect(text).toContain('transactions');

    expect(text).not.toContain('trackingNumber');
    expect(text).not.toContain('shippingAddress');
    expect(text).not.toMatch(/\bdelivered\b/i);
    expect(text).not.toMatch(/total:\s*Total order amount/i);
    expect(text).not.toMatch(/items:\s*Array of items/i);
  });

  it('订单状态与退款状态名称与系统定义一致', () => {
    for (const label of Object.values(ORDER_STATUS_LABEL)) {
      expect(text).toContain(label);
    }
    for (const label of Object.values(REFUND_STATUS_LABEL)) {
      expect(text).toContain(label);
    }
    expect(text).toContain('independent of orderStatus');
  });

  it('声明只读售后边界与不编造结果', () => {
    expect(text).toContain('CANNOT cancel an order');
    expect(text).toMatch(/NEVER say that an order has been cancelled/i);
    expect(text).toMatch(/no self-service cancel action/i);
    expect(text).toMatch(/no customer confirm-receipt action/i);
    expect(text).toMatch(/no fixed-day auto-completion/i);
    expect(text).toMatch(/do not return logistics\/tracking fields/i);
    expect(text).toMatch(/Do not promise fixed review or refund durations/i);
    expect(text).toMatch(/Do NOT fabricate order information/i);
  });

  it('工具失败时如实说明并保留预览接地规则', () => {
    expect(text).toMatch(/tool call fails or returns an error/i);
    expect(text).toContain('could not be queried');
    expect(text).toContain('previewCheckout');
    expect(text).toContain('Do NOT infer stacking rules yourself');
  });
});
