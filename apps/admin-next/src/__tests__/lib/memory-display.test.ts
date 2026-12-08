import { describe, expect, it } from 'vitest';
import { formatMemoryValue } from '@/lib/memory-display';

describe('formatMemoryValue', () => {
  it('翻译实名状态与语言偏好', () => {
    expect(formatMemoryValue('kyc_verified', 'true')).toBe('已实名');
    expect(formatMemoryValue('kyc_verified', 'false')).toBe('未实名');
    expect(formatMemoryValue('language', 'zh')).toBe('中文');
    expect(formatMemoryValue('language', 'en')).toBe('英文');
  });

  it('未知键与未知值一律回退原文', () => {
    expect(formatMemoryValue('city', '宿务')).toBe('宿务');
    expect(formatMemoryValue('kyc_verified', 'pending')).toBe('pending');
    expect(formatMemoryValue('language', 'ja')).toBe('ja');
  });

  it('空值返回空串，由调用方兜底', () => {
    expect(formatMemoryValue('language', null)).toBe('');
    expect(formatMemoryValue('language', '')).toBe('');
  });
});
