import { supportChannelGuide } from './support-channel-guide';

describe('supportChannelGuide', () => {
  it('中文问句返回站内路径，且不含电话号码', () => {
    const text = supportChannelGuide('客服电话是多少');
    expect(text).toContain('客服中心');
    expect(text).toContain('留言');
    expect(text).not.toMatch(/\d{7,}|电话[:：]\s*\d|热线[:：]\s*\d/);
  });

  it('英文问句返回英文指引', () => {
    const text = supportChannelGuide('how can I contact support');
    expect(text).toContain('Customer Support');
    expect(text).toContain('message');
  });

  it('没有用户问句时按中文默认返回（兼容旧调用）', () => {
    expect(supportChannelGuide()).toContain('客服中心');
  });
});
