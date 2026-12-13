import { detectLanguage } from '@api/common/utils/language';

/**
 * 顾问客服渠道时的固定指引。
 *
 * ── 为什么是代码常量 ──
 * 用户问「客服电话是多少」时，知识库不一定有号码。让模型自由生成，
 * 很容易编造一个不存在的电话/微信号（比答不上来更糟）。这里只给
 * 站内路径：客服中心入口 + 留言入口，不承诺转接、不出现任何号码。
 *
 * 语言跟随用户问句：只有明确的英文提问回英文；中文、混合与判不出
 * （空串/纯数字/纯符号）都回中文——与 replyLanguageInstruction 的
 * 「不明确时用中文」一致，避免中文用户收到英文指引。
 */
const SUPPORT_CHANNEL_GUIDE: Record<'zh' | 'en', string> = {
  zh: '您可以在 App 内进入「我的 → 客服中心」查看联系方式并提交在线咨询，也可以直接在这里留言，我们会尽快回复您。',
  en: 'You can open "Me → Customer Support" in the app to see ways to reach us and start an online chat, or leave a message here and we will reply as soon as possible.',
};

/** 按用户问句语言返回固定渠道指引；不含电话号码或第三方账号。 */
export function supportChannelGuide(userText?: string | null): string {
  const zh = detectLanguage(String(userText ?? '')) !== 'en';
  return SUPPORT_CHANNEL_GUIDE[zh ? 'zh' : 'en'];
}
