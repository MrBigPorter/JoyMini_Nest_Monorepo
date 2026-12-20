import { detectLanguage, replyLanguageInstruction } from './language';

describe('language policy', () => {
  it('detects zh/en/mixed/unknown', () => {
    expect(detectLanguage('我的订单到哪了')).toBe('zh');
    expect(detectLanguage('Where is my order?')).toBe('en');
    expect(detectLanguage('我的 order 到哪了')).toBe('mixed');
    expect(detectLanguage('123 !!!')).toBe('unknown');
  });

  it('instruction follows the detected language', () => {
    expect(replyLanguageInstruction('你好')).toContain(
      'Reply in Simplified Chinese',
    );
    expect(replyLanguageInstruction('hello')).toContain('Reply in English');
    expect(replyLanguageInstruction('')).toContain(
      "same language as the user's latest message",
    );
  });

  it('mixed input resolves deterministically instead of leaving the choice to the model', () => {
    expect(replyLanguageInstruction('我的 order 到哪了')).toContain(
      'Reply in Simplified Chinese',
    );
    expect(replyLanguageInstruction('GCash 怎么用')).toContain(
      'Reply in Simplified Chinese',
    );
    expect(replyLanguageInstruction('Where is my 订单?')).toContain(
      'Reply in English',
    );
  });

  it('instruction overrides the source-document language', () => {
    expect(replyLanguageInstruction('退款多久到账？')).toContain(
      'even if the policy documents, tool results, or earlier turns are in English',
    );
    expect(replyLanguageInstruction('How long does a refund take?')).toContain(
      'even if the policy documents, tool results, or earlier turns are in Chinese',
    );
  });
});
