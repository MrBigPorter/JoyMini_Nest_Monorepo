import { KYC_STATUS_LABEL } from '@lucky/shared';
import { kycPromptConfig } from './kyc-prompt';

describe('KYC 提示词状态与时效口径', () => {
  const text = JSON.stringify(kycPromptConfig);

  it('状态映射与系统六态定义一致', () => {
    expect(KYC_STATUS_LABEL[0]).toBe('Draft');
    expect(KYC_STATUS_LABEL[1]).toBe('Reviewing');
    expect(KYC_STATUS_LABEL[2]).toBe('Rejected');
    expect(KYC_STATUS_LABEL[3]).toBe('Need More Info');
    expect(KYC_STATUS_LABEL[4]).toBe('Approved');
    expect(KYC_STATUS_LABEL[5]).toBe('Auto Rejected (Risk)');

    expect(text).toContain('kycStatus = 0**: Draft');
    expect(text).toContain('kycStatus = 1**: Reviewing');
    expect(text).toContain('kycStatus = 2**: Rejected');
    expect(text).toContain('kycStatus = 3**: Need More Info');
    expect(text).toContain('kycStatus = 4**: Approved');
    expect(text).toContain('kycStatus = 5**: Auto Rejected (Risk)');
  });

  it('不承诺固定审核时长或所有功能权限', () => {
    expect(text).not.toMatch(/1-3 business days|business days/i);
    expect(text).not.toMatch(/full access to all features/i);
    expect(text).toContain('Review time varies');
    expect(text).toContain('do NOT promise a fixed review duration');
  });

  it('仍保持只读与隐私边界', () => {
    expect(text).toContain('You CANNOT submit KYC documents');
    expect(text).toContain(
      'Do NOT ask users to share sensitive ID information',
    );
  });
});
