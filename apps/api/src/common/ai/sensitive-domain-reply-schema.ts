/**
 * 敏感业务域确定性回复模板的纯模型与校验（不依赖配置中心，避免循环引用）。
 *
 * 业务在管理端维护 KYC / 人脸识别 / 证件上传 / 提现的引导话术；代码负责
 * 结构、语言完整性与安全边界。配置中心只存通过本文件校验后的合法覆盖值。
 *
 * 约束（见 openspec/changes/chat-sensitive-domain-templates）：
 *   - zh / en 必须同时存在，缺失时拒绝写入，不静默用另一种语言补齐；
 *   - 模板只描述站内路径，不得索要银行卡号、身份证号、密码等敏感字段；
 *   - 允许 {kycStatus} / {entryPath} 两个安全占位，取不到时由渲染层整行移除。
 */

export const SENSITIVE_DOMAIN_TEMPLATE_KEYS = [
  'kyc_face_verification',
  'kyc_document_upload',
  'withdrawal_guide',
] as const;

export type SensitiveDomainTemplateKey =
  (typeof SENSITIVE_DOMAIN_TEMPLATE_KEYS)[number];

export const SENSITIVE_DOMAIN_LANGUAGES = ['zh', 'en'] as const;

export type SensitiveDomainLanguage =
  (typeof SENSITIVE_DOMAIN_LANGUAGES)[number];

export interface SensitiveDomainReplyTemplate {
  zh: string;
  en: string;
}

export interface SensitiveDomainReplyConfig {
  version: 1;
  templates: Partial<Record<SensitiveDomainTemplateKey, SensitiveDomainReplyTemplate>>;
}

export type SensitiveDomainReplyConfigResult =
  | { ok: true; value: SensitiveDomainReplyConfig }
  | { ok: false; message: string };

/** 单条模板上限：足够写清步骤，又不至于让配置页变成一篇文章。 */
export const MAX_SENSITIVE_DOMAIN_TEMPLATE_CHARS = 2000;

const ALLOWED_TEMPLATE_KEYS: ReadonlySet<string> = new Set(
  SENSITIVE_DOMAIN_TEMPLATE_KEYS,
);

/**
 * 出厂默认模板：管理端未配置时直接生效。
 *
 * 文案只给站内路径与自查步骤，不出现「请提供 / 发给我」类索要措辞；
 * 占位行默认不写，运营需要时再自行添加。
 */
export const DEFAULT_SENSITIVE_DOMAIN_REPLY_TEMPLATES: Readonly<
  Record<SensitiveDomainTemplateKey, SensitiveDomainReplyTemplate>
> = Object.freeze({
  kyc_face_verification: Object.freeze({
    zh: [
      '人脸识别不通过，可以按这几步排查：',
      '1. 到光线均匀的地方，正对镜头，让整张脸都在取景框内；',
      '2. 摘下口罩、帽子和墨镜，避免逆光和强反光；',
      '3. 按提示慢慢完成眨眼、转头等动作，不要移动太快；',
      '4. 退出后重新进入「身份认证」页面再试一次；多次失败可提交人工审核。',
    ].join('\n'),
    en: [
      'If face verification keeps failing, try these steps:',
      '1. Find even lighting and face the camera directly with your whole face in frame.',
      '2. Remove masks, hats and sunglasses, and avoid backlight or strong glare.',
      '3. Follow the blink and head-turn prompts slowly without moving too fast.',
      '4. Reopen the Identity Verification page and try again; if it still fails, submit a manual review.',
    ].join('\n'),
  }),
  kyc_document_upload: Object.freeze({
    zh: [
      '证件上传失败时，可以这样处理：',
      '1. 使用证件原件拍摄，保证四角完整、文字清晰、没有反光和遮挡；',
      '2. 按页面提示分别上传证件正面和反面，照片保持正对、不裁切；',
      '3. 如果一直停留在上传中，切换网络或退出后重新进入认证页再试；',
      '4. 多次失败可以在认证页提交人工审核。',
    ].join('\n'),
    en: [
      'If document upload keeps failing, try this:',
      '1. Photograph the original document with all four corners visible, text sharp, and no glare or obstruction.',
      '2. Upload the front and back separately as prompted, keeping the photo straight and uncropped.',
      '3. If the upload keeps spinning, switch networks or reopen the verification page and try again.',
      '4. If it still fails, submit a manual review on that page.',
    ].join('\n'),
  }),
  withdrawal_guide: Object.freeze({
    zh: [
      '提现可以在 App 内完成：',
      '1. 打开「我的」→「钱包」→「提现」；',
      '2. 选择到账渠道，填写本人实名账号；',
      '3. 输入提现金额，确认手续费和实际到账金额后提交；',
      '4. 按页面提示完成安全验证，到账时间以提现页面说明为准。',
      '提现只支持本人实名账号，限额和手续费以页面显示为准。',
    ].join('\n'),
    en: [
      'You can withdraw inside the app:',
      '1. Go to Me → Wallet → Withdraw.',
      '2. Choose a payout channel and enter your own verified account.',
      '3. Enter the amount, check the fee and net amount, then submit.',
      '4. Complete the security check as prompted. Arrival time follows the note on the withdrawal page.',
      'Withdrawals only support your own verified account; limits and fees follow what the page shows.',
    ].join('\n'),
  }),
});

/** 深拷贝默认配置，避免配置中心把共享对象引用出去。 */
export function cloneDefaultSensitiveDomainReplyConfig(): SensitiveDomainReplyConfig {
  const templates: SensitiveDomainReplyConfig['templates'] = {};
  for (const key of SENSITIVE_DOMAIN_TEMPLATE_KEYS) {
    const def = DEFAULT_SENSITIVE_DOMAIN_REPLY_TEMPLATES[key];
    templates[key] = { zh: def.zh, en: def.en };
  }
  return { version: 1, templates };
}

/**
 * 校验并归一化任意输入（管理端写入值 / DB 历史值 / Redis 缓存值）。
 * 成功时返回全新对象，未知字段被丢弃。
 */
export function normalizeSensitiveDomainReplyConfig(
  raw: unknown,
): SensitiveDomainReplyConfigResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, message: '敏感域回复模板必须是对象' };
  }
  const item = raw as Record<string, unknown>;

  const version = item.version === undefined ? 1 : item.version;
  if (version !== 1) {
    return { ok: false, message: '敏感域回复模板版本只支持 1' };
  }

  const rawTemplates = item.templates;
  if (
    !rawTemplates ||
    typeof rawTemplates !== 'object' ||
    Array.isArray(rawTemplates)
  ) {
    return { ok: false, message: 'templates 必须是非空对象' };
  }

  const entries = Object.entries(rawTemplates as Record<string, unknown>);
  if (entries.length === 0) {
    return { ok: false, message: 'templates 至少要配置一条模板' };
  }

  const templates: SensitiveDomainReplyConfig['templates'] = {};
  for (const [key, value] of entries) {
    if (!ALLOWED_TEMPLATE_KEYS.has(key)) {
      return { ok: false, message: `未知的模板 key：${key}` };
    }
    const parsed = normalizeTemplate(value, key);
    if (!parsed.ok) return parsed;
    templates[key as SensitiveDomainTemplateKey] = parsed.value;
  }

  return { ok: true, value: { version: 1, templates } };
}

function normalizeTemplate(
  raw: unknown,
  key: string,
): { ok: true; value: SensitiveDomainReplyTemplate } | { ok: false; message: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, message: `模板「${key}」必须是对象` };
  }
  const item = raw as Record<string, unknown>;

  const result = { zh: '', en: '' };
  for (const language of SENSITIVE_DOMAIN_LANGUAGES) {
    const value = typeof item[language] === 'string' ? item[language].trim() : '';
    if (!value) {
      return {
        ok: false,
        message: `模板「${key}」缺少 ${language} 版本，zh / en 必须同时配置`,
      };
    }
    if (value.length > MAX_SENSITIVE_DOMAIN_TEMPLATE_CHARS) {
      return {
        ok: false,
        message: `模板「${key}」的 ${language} 版本超过 ${MAX_SENSITIVE_DOMAIN_TEMPLATE_CHARS} 字`,
      };
    }
    result[language] = value;
  }

  return { ok: true, value: result };
}
