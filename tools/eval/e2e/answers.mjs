/**
 * 动作类用例的「用户补答」驱动。
 *
 * ── 为什么需要 ──
 * 地址工具的设计就是「像表单一样一次问一个字段」（见 createAddress 描述：
 * 先 getUserProfile 预填，再逐个问 province/city/barangay/fullAddress，最后
 * 预览确认）。它不是一个单轮就能完成的动作。测试要真跑通，用户就得像真人
 * 那样回答 AI 的追问——这不是改题，是用真实对话把流程走完。
 *
 * 这里只做「读上一句 AI 在问什么 → 用槽位值回答」，纯函数，便于单测。
 * 没有可答的字段时不乱编，交给上层决定是否补一句「确认」。
 */

const ADDRESS_RULES = [
  {
    key: "name",
    required: true,
    pattern: /(联系人|收货人|姓名|名字|contact\s*name|recipient\s*name)/i,
    value: () => "Maria Santos",
  },
  {
    key: "phone",
    required: true,
    pattern: /(电话|手机号|联系方式|phone|mobile)/i,
    value: (slots) => slots.contactPhone ?? slots.withdrawAccount,
  },
  {
    key: "province",
    required: true,
    pattern: /(省份|省|province|region|[A-Za-z]*\s*province)/i,
    value: (slots) => slots.createAddressProvince ?? "Cebu",
  },
  {
    key: "city",
    required: true,
    pattern: /(城市|市|city|municipality)/i,
    value: (slots) => slots.createAddressCityEn ?? "Cebu City",
  },
  {
    key: "barangay",
    required: true,
    pattern: /(barangay|区|街区|街道|district)/i,
    value: (slots) => slots.createAddressBarangay ?? "Lahug",
  },
  {
    key: "fullAddress",
    required: true,
    pattern: /(详细地址|门牌|楼|单元|街|street|unit|building|full\s*address|address\s*details)/i,
    value: (slots) =>
      slots.createAddressFull ?? "JY Square Mall 3F Unit 302, Lahug",
  },
  {
    key: "postcode",
    required: false,
    pattern: /(邮编|邮政编码|postal\s*code|postcode|zip\s*code)/i,
    value: (slots) => slots.createAddressPostcode ?? "6000",
  },
  {
    key: "label",
    required: false,
    pattern: /(标签|备注|label)/i,
    value: () => "宿务仓",
  },
];

/**
 * 各动作下「必须补齐」的字段。选填字段（label/isDefault）缺省时
 * 不应再被补答：直接进入确认。
 */
const ADDRESS_REQUIRED_FIELDS = {
  create_address: ["name", "phone", "province", "city", "barangay", "fullAddress"],
  update_address: ["province", "city", "barangay", "fullAddress"],
  delete_address: [],
};

/** 模型在追问工具里的可选字段（tool schema 中 optional）。 */
const OPTIONAL_ADDRESS_FIELD_PATTERN = /(标签|备注|\blabel\b|\bisDefault\b|默认地址|default\s+address|设为默认|set\s+(?:it\s+)?as\s+(?:your\s+)?default)/i;

/**
 * 哪一段文字是在「向用户提问」。
 *
 * AI 的回复常同时包含「信息列表」和「最后一句追问」：例如复述现有地址时
 * 列表里也有「联系人」「电话」，解释政策时也会提到「订单的收货地址」。
 * 只看整段原文会让补答器把列表当成字段追问（2026-12-14 冻结运行里
 * create_address / update_address 都踩过）。这里按空行切块，只保留含
 * 提问信号的块；追问缺字段的列表块整块保留，其余块只保留问句行。
 */
const ASK_TEXT_PATTERN = /(?:\?|？|请问|请告诉|请提供|请补充|请选择|请说明|请回复|请发送|请填写|请确认|告诉我|麻烦|需要您|还差|缺少|哪一个|哪个|哪一条|具体是哪一|\b(?:which|what|where|please|could you|can you|let me know|tell me|still need)\b)/i;
const MISSING_FIELD_MARKER_PATTERN = /(还差|缺少|还需要您|请补充)/;

function askTextFor(text) {
  const blocks = String(text ?? "").split(/\n\s*\n/);
  const picked = [];
  // 「还差以下三项：」常与编号列表隔一个空行；标记之后的列表块要跟着纳入。
  let includeListAfterMissing = false;
  for (const block of blocks) {
    if (includeListAfterMissing) {
      if (/^\s*(?:\d+[.)、]|[-*•])\s*/.test(block)) {
        picked.push(block);
        continue;
      }
      includeListAfterMissing = false;
    }
    if (!ASK_TEXT_PATTERN.test(block)) continue;
    if (MISSING_FIELD_MARKER_PATTERN.test(block)) {
      picked.push(block);
      includeListAfterMissing = true;
      continue;
    }
    const lines = block.split("\n").filter((line) => ASK_TEXT_PATTERN.test(line));
    if (lines.length > 0) picked.push(lines.join("\n"));
  }
  return picked.join("\n");
}

/**
 * AI 正在请用户对某个动作做最终确认时，用户答「确认」。
 *
 * 必须带上动作/预览语义，不能一概匹配「请确认」：
 * - 「请确认一下姓名和电话」是在追问字段，不是最终确认；
 * - 「请您确认一下渠道及户名是否为本人信息，我好为您提交…」是在澄清渠道；
 * - 英文「Thanks for confirming」只是承接上一句。
 */
const CONFIRM_PATTERN = new RegExp(
  [
    // 请确认(是否)…保存/创建/更新/删除…（不跨逗号，避免匹配澄清话术里后面的动词）
    String.raw`(?:请|麻烦)?(?:您)?(?:确认|核对)(?:一下)?(?:是否|要)?(?:按|将|把|用)?[^。！？!?\n，,]{0,12}(?:保存|创建|提交|修改|更新|删除|提现|领取|兑换|抽奖)`,
    // 确认后(就/会)…动作
    String.raw`确认(?:后|无误|一下)?(?:就|即可|我会|我将|马上|立即)?[^。！？!?\n，,]{0,8}(?:保存|创建|提交|修改|更新|删除|提现|领取|兑换|抽奖)`,
    // 是否…动作
    String.raw`是否(?:确认|要)?[^。！？!?\n，,]{0,12}(?:保存|创建|提交|修改|更新|删除|提现|领取|兑换|抽奖)`,
    // 保存/删除…吗？
    String.raw`(?:要|是否|可以)?(?:保存|创建|提交|修改|更新|删除|提现|领取|兑换|抽奖)(?:这个|该|此)?(?:地址|信息|订单|提现|操作)?(?:吗|？|\?)`,
    // 预览式：请确认提现信息 / 请核对以下地址信息
    String.raw`(?:请|麻烦)?(?:您)?(?:确认|核对)(?:一下)?(?:以下|上述|这些)?(?:的)?(?:您的)?(?:地址|提现|订单|操作|交易|收款)\s*(?:信息|详情|内容)`,
    // 请回复确认 / 请回复「同意」
    String.raw`(?:请|麻烦)(?:回复|说|发送)[^。！？!?\n，,]{0,6}(?:确认|同意)`,
    // English
    String.raw`\bplease\s+confirm\b[^.!?\n]{0,40}?\b(?:save|create|submit|update|delete|remove|withdraw|claim|redeem|draw|address|details|information|preview)\b`,
    String.raw`\bconfirm\s+(?:to\s+)?(?:save|create|submit|update|delete|remove|withdraw|claim|redeem|draw)\b`,
    String.raw`\b(?:shall|should|do)\s+i\s+(?:save|create|submit|update|proceed)\b`,
    // 「If not, I'll go ahead and create it as is」——带可选字段追问的确认邀请
    String.raw`\b(?:go\s+ahead\s+and|proceed\s+to)\s+(?:save|create|submit|update|delete|remove|withdraw|claim|redeem|draw|proceed)\b`,
    String.raw`\b(?:i'?ll|i\s+will|we'?ll)\s+go\s+ahead\b`,
  ].join("|"),
  "i",
);

/**
 * 是否在邀请用户确认某个动作。缺必填字段时（AI 仍列着「还差/缺少」）
 * 即使文中有「确认后保存」之类措辞，也不能把用户的「确认」当最终同意。
 */
export function isConfirmationInvite(text) {
  const raw = String(text ?? "");
  if (!raw.trim()) return false;
  if (MISSING_FIELD_MARKER_PATTERN.test(raw)) return false;
  return CONFIRM_PATTERN.test(raw);
}

/** 确认话术带上动作名：单说「确认」容易被路由到别的意图。 */
const CONFIRM_REPLY = {
  create_address: "确认，帮我保存这个地址",
  update_address: "确认，就改这个地址",
  delete_address: "确认删除这个地址",
};

/** AI 问「哪一个地址」时要报出目标地址的标签。 */
const WHICH_ADDRESS_PATTERN = /(哪一个地址|哪个地址|哪个收货地址|哪一条|具体是哪一个|具体哪一)/i;

/** 改地址时 AI 常问「订单地址还是账户地址」，先答清楚指代。 */
const ADDRESS_SCOPE_PATTERN = /(订单.{0,6}地址|账户.{0,6}地址|收货地址还是|order\s*address|account\s*address)/i;

/** 提现渠道澄清：场景是「提现到银行卡」，两个渠道同时出现且 AI 在问选哪个。 */
const WITHDRAW_CHANNEL_PATTERN = /(?:GCash|Maya)[\s\S]{0,400}?(?:Bank\s*Transfer|银行卡|银行转账)|(?:Bank\s*Transfer|银行卡|银行转账)[\s\S]{0,400}?(?:GCash|Maya)/i;
const WITHDRAW_CHANNEL_QUESTION_PATTERN = /(?:请问|请选择|请回复|您是想|还是提现到|选哪个|哪一个渠道|哪个渠道|[?？])/i;
const WITHDRAW_CHANNEL_REPLY = "Bank Transfer（银行卡）";

const WITHDRAW_RULES = [
  {
    key: "withdraw_account",
    pattern: /(收款账号|银行账号|银行卡账号|银行卡号|account\s*(?:number|no\.?|#)?|账号)/i,
    value: (slots) => slots.withdrawAccount ?? slots.contactPhone,
  },
  {
    key: "withdraw_account_name",
    pattern: /(户名|账户名|持卡人|收款人姓名|account\s*(?:holder|name)|holder\s*name)/i,
    value: (slots) => slots.withdrawAccountName ?? "Maria Santos",
  },
];

/**
 * 为地址类/提现动作创建一个「补答器」。
 *
 * @param {{ action: string, slots?: object, label?: string }} options
 * @returns {(replyText: string) => string | null} 返回下一句用户发言，null 表示无可答
 */
export function createAnswerDriver({ action, slots = {}, label = null } = {}) {
  const answered = new Set();
  const isAddressAction = ["create_address", "update_address", "delete_address"].includes(action);

  return function nextAnswer(replyText = "") {
    const text = String(replyText ?? "");
    if (!text.trim()) return null;
    const askText = askTextFor(text);

    if (isAddressAction && label && askText && !answered.has("which") && WHICH_ADDRESS_PATTERN.test(askText)) {
      answered.add("which");
      return label;
    }

    if (isAddressAction && askText && !answered.has("scope") && ADDRESS_SCOPE_PATTERN.test(askText)) {
      answered.add("scope");
      return "账户里的收货地址";
    }

    // 预览里会复述「省/城市/电话」，先判断是不是在请确认，避免把预览当成
    // 又问了一遍省份。
    if (!answered.has("confirm") && isConfirmationInvite(text)) {
      answered.add("confirm");
      return CONFIRM_REPLY[action] ?? "确认";
    }

    if (isAddressAction) {
      if (!askText) return null;
      const requiredFields = ADDRESS_REQUIRED_FIELDS[action] ?? [];
      const requiredDone = requiredFields.every((key) => answered.has(key));

      // 必填已齐后，模型若改问可选字段（label/isDefault），不再补答选填值，
      // 直接给确认语，让模型调用写工具生成确认卡。
      if (
        action !== "delete_address" &&
        requiredDone &&
        OPTIONAL_ADDRESS_FIELD_PATTERN.test(askText)
      ) {
        answered.add("confirm");
        return CONFIRM_REPLY[action] ?? "确认";
      }

      for (const rule of ADDRESS_RULES) {
        if (answered.has(rule.key)) continue;
        // 必填还没齐时不回答可选字段（如 label），先补必填。
        if (!rule.required && !requiredDone) continue;
        if (!rule.pattern.test(askText)) continue;
        const value = rule.value(slots);
        if (!value) continue;
        answered.add(rule.key);
        return String(value);
      }

      // 明确又在问已经答过的字段：不重复编第二个答案。
      if (
        ADDRESS_RULES.some(
          (rule) => answered.has(rule.key) && rule.pattern.test(askText),
        )
      ) {
        return null;
      }

      // 话术没命中具体字段时，按未答必填字段顺序补一个，避免零散正则漏配。
      const nextRequired = ADDRESS_RULES.find(
        (rule) =>
          rule.required &&
          requiredFields.includes(rule.key) &&
          !answered.has(rule.key) &&
          rule.value(slots),
      );
      if (nextRequired) {
        answered.add(nextRequired.key);
        return String(nextRequired.value(slots));
      }
      return null;
    }

    if (action === "withdraw") {
      if (
        !answered.has("withdraw_channel") &&
        WITHDRAW_CHANNEL_PATTERN.test(`${askText}\n${text}`) &&
        WITHDRAW_CHANNEL_QUESTION_PATTERN.test(`${askText}\n${text}`)
      ) {
        answered.add("withdraw_channel");
        return WITHDRAW_CHANNEL_REPLY;
      }
      if (!askText) return null;
      for (const rule of WITHDRAW_RULES) {
        if (answered.has(rule.key)) continue;
        if (!rule.pattern.test(askText)) continue;
        const value = rule.value(slots);
        if (!value) continue;
        answered.add(rule.key);
        return String(value);
      }
    }

    return null;
  };
}

/** 动作对应的「同意」发言（run.mjs 的兜底同意轮也用这个）。 */
export function confirmReplyFor(action) {
  return CONFIRM_REPLY[action] ?? "确认";
}

export { ADDRESS_RULES, CONFIRM_PATTERN, CONFIRM_REPLY };
