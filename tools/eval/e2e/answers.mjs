/**
 * 动作类用例的用户模拟输入契约（Knowledge Boundary）。
 *
 * ── 为什么需要 ──
 * 写动作（地址增改删、提现、领券/兑换/抽奖）需要用户在多轮追问里补齐
 * 字段并确认。补答由后端评测专用 LLM 用户模拟器生成（见
 * ai-eval-user-simulator.service.ts），不再用正则猜 AI 的话术。
 *
 * 这里只做两件纯数据的事：
 *   1. buildUserSimulationSpec：从 fixture slots、地址标签与用例本身构造
 *      「用户目标 + 用户事实」，绝不传入 expectedAnswer / 判官标准 / 确认卡
 *      断言 / 内部工具轨迹。
 *   2. buildSimulatorHistory：把已发生轮次压成 user/assistant 文本历史。
 *
 * 缺必填事实时直接抛错，让用例在开跑前显式报准备错误，不让模型猜。
 */
import { ADDRESS_LABELS } from "./fixtures.mjs";

const CONTACT_NAME = "Maria Santos";
const CLAIM_COUPON_NAME = "Big Spender — ₱200 Off";

function trimmed(value) {
  return typeof value === "string" ? value.trim() : "";
}

function buildNewAddress(slots, action, { includeLabel = true } = {}) {
  const newAddress = {
    province: trimmed(slots.createAddressProvince),
    city: trimmed(slots.createAddressCityEn),
    barangay: trimmed(slots.createAddressBarangay),
    fullAddress: trimmed(slots.createAddressFull),
    postcode: trimmed(slots.createAddressPostcode),
  };
  if (includeLabel) {
    newAddress.label = trimmed(slots.createAddressLabel) || "宿务仓";
  }
  for (const key of ["province", "city", "barangay", "fullAddress"]) {
    if (!newAddress[key]) {
      throw new Error(`用户模拟事实缺失：${action}.newAddress.${key}`);
    }
  }
  if (!newAddress.postcode) delete newAddress.postcode;
  return newAddress;
}

function buildAddressContactFacts(action, slots) {
  const contactPhone = trimmed(slots.contactPhone);
  if (!contactPhone) {
    throw new Error(`用户模拟事实缺失：${action}.contactPhone`);
  }
  return {
    contactName: CONTACT_NAME,
    contactPhone,
  };
}

/**
 * 构造用户模拟器输入：{ action, goal, facts }。
 *
 * @param {{ action: string, testCase?: object, slots?: object }} input
 * @returns {{ action: string, goal: string, facts: object }}
 */
export function buildUserSimulationSpec({ action, testCase = {}, slots = {} } = {}) {
  const verify = testCase.verify ?? {};
  switch (action) {
    case "claim_coupon":
      return {
        action,
        goal: "领取账户里可以领的 Big Spender — ₱200 Off 优惠券",
        facts: { couponName: CLAIM_COUPON_NAME },
      };
    case "redeem_code": {
      const redeemCode = trimmed(slots.redeemCode) || trimmed(slots.code);
      if (!redeemCode) {
        throw new Error("用户模拟事实缺失：redeem_code.redeemCode");
      }
      return {
        action,
        goal: `用兑换码 ${redeemCode} 兑换优惠券`,
        facts: { redeemCode },
      };
    }
    case "draw":
      return {
        action,
        goal: "使用账户里的抽奖券参与一次抽奖",
        facts: {},
      };
    case "create_address":
      return {
        action,
        goal: "在账户里新增一个宿务的收货地址",
        facts: {
          ...buildAddressContactFacts(action, slots),
          newAddress: buildNewAddress(slots, action),
        },
      };
    case "update_address": {
      const label = trimmed(verify.label) || ADDRESS_LABELS.manila;
      return {
        action,
        goal: `把账户里已保存的「${label}」收货地址改成宿务的新地址`,
        facts: {
          ...buildAddressContactFacts(action, slots),
          addressToUpdate: { label, city: "马尼拉" },
          savedAddressLabels: [ADDRESS_LABELS.manila, ADDRESS_LABELS.baguio],
          // 不改标签：确认卡上的「标签」要保留原标签才能证明改的是哪一条地址。
          newAddress: buildNewAddress(slots, action, { includeLabel: false }),
        },
      };
    }
    case "delete_address": {
      const label = trimmed(verify.label) || ADDRESS_LABELS.baguio;
      return {
        action,
        goal: `删除账户里已保存的「${label}」收货地址`,
        facts: {
          addressToDelete: {
            label,
            city: trimmed(slots.deleteAddressCity) || "碧瑶",
          },
        },
      };
    }
    case "withdraw": {
      const accountNumber = trimmed(slots.withdrawAccount);
      if (!accountNumber) {
        throw new Error("用户模拟事实缺失：withdraw.accountNumber");
      }
      const amount = Number(slots.withdrawAmount ?? 200);
      if (!Number.isFinite(amount) || amount <= 0) {
        throw new Error("用户模拟事实缺失：withdraw.amount");
      }
      return {
        action,
        goal: `从钱包提现 ₱${amount} 到银行卡`,
        facts: {
          amount,
          currency: "PHP",
          channel: "Bank Transfer（银行卡）",
          accountNumber,
          accountHolder: trimmed(slots.withdrawAccountName) || CONTACT_NAME,
        },
      };
    }
    default:
      throw new Error(`用户模拟器不支持的动作：${String(action)}`);
  }
}

/**
 * 把已发生轮次压成模拟器历史：用户问句 + 助手文字回复（空回复/确认卡省略）。
 *
 * @param {Array<{question?: string, reply?: {content?: string}|null}>} rounds
 * @returns {Array<{role: "user"|"assistant", content: string}>}
 */
export function buildSimulatorHistory(rounds = []) {
  const history = [];
  for (const round of rounds ?? []) {
    const question = trimmed(round?.question);
    if (question) history.push({ role: "user", content: question });
    const content = trimmed(round?.reply?.content);
    if (content) history.push({ role: "assistant", content });
  }
  return history;
}
