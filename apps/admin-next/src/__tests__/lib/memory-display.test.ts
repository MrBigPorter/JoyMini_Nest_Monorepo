import { describe, expect, it } from 'vitest';
import {
  formatMemoryValue,
  memoryKeyLabel,
  memoryKeyStatus,
} from '@/lib/memory-display';
import type { MemoryKeyDef } from '@/type/types';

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

function def(overrides: Partial<MemoryKeyDef> = {}): MemoryKeyDef {
  return {
    kind: 'fact',
    key: 'city',
    label: '常驻地',
    description: '用户常驻地。',
    examples: [],
    core: true,
    enabled: true,
    ...overrides,
  };
}

describe('memoryKeyLabel', () => {
  it('schema.label 优先于内置标签与原始 key', () => {
    expect(memoryKeyLabel('city', [def()], 'fact')).toBe('常驻地');
    expect(
      memoryKeyLabel('hobby', [def({ key: 'hobby', label: '爱好' })]),
    ).toBe('爱好');
  });

  it('缺 schema 时回退内置标签，再回退原始 key', () => {
    expect(memoryKeyLabel('city', [], 'fact')).toBe('所在城市');
    expect(memoryKeyLabel('addressAs', [])).toBe('称呼');
    expect(memoryKeyLabel('unknown_key', [])).toBe('unknown_key');
  });

  it('同 key 多个 kind 时优先匹配记忆自身 kind', () => {
    const schema = [
      def({ kind: 'fact', key: 'code', label: '事实码' }),
      def({ kind: 'preference', key: 'code', label: '偏好码' }),
    ];
    expect(memoryKeyLabel('code', schema, 'preference')).toBe('偏好码');
    expect(memoryKeyLabel('code', schema, 'fact')).toBe('事实码');
  });
});

describe('memoryKeyStatus', () => {
  it('空 schema = 自由抽取，未登记不加徽标', () => {
    expect(memoryKeyStatus('city', 'fact', [])).toBeNull();
  });

  it('schema 中不存在的键标为未登记', () => {
    expect(memoryKeyStatus('hobby', 'preference', [def()])).toBe(
      'unregistered',
    );
  });

  it('已登记但停用的键标为已停用，启用键无徽标', () => {
    expect(memoryKeyStatus('city', 'fact', [def({ enabled: false })])).toBe(
      'disabled',
    );
    expect(memoryKeyStatus('city', 'fact', [def()])).toBeNull();
  });
});
