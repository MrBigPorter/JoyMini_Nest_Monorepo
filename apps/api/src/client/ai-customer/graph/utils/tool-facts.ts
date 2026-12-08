/**
 * 工具事实提取（确定性）。
 *
 * 背景：agent-runner 的 ToolMessage 只活在一轮里，orchestrator 只把最终文本
 * 写回 state.messages。下一轮模型看不到 couponId / channelId，只能猜。
 * 这里把「模型下一轮真正需要的少量事实」从工具结果里挑出来，写进
 * contextState.slots，由 formatContextSummary 每轮注入。
 *
 * 只收白名单字段，避免把整份业务对象塞进上下文。
 */

export interface ToolCallInfo {
  name: string;
  args: Record<string, any>;
  result: string;
}

/**
 * 工具事实键的唯一清单。
 *
 * 与用户会话属性共用 `contextState.slots` 命名空间，抽取层、注入层与
 * 管理端 schema 校验都要靠这份清单判断「这个键是业务工具写的，用户值
 * 不能覆盖」。定义在 common/ai 供配置校验复用，这里仅再导出。
 */
export {
  TOOL_FACT_SLOT_KEYS,
  type ToolFactSlotKey,
} from '@api/common/ai/tool-fact-keys';

const MAX_LIST_ITEMS = 5;

interface ParsedResult {
  ok: boolean;
  data: any;
}

/** 兼容 toolSuccess 原始 JSON 与 stripToolResult 之后的裸 data。 */
function parseResult(raw: string): ParsedResult | null {
  try {
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      'ok' in parsed
    ) {
      return parsed.ok === true
        ? { ok: true, data: (parsed as any).data }
        : { ok: false, data: null };
    }
    return { ok: true, data: parsed };
  } catch {
    return null;
  }
}

interface CouponFact {
  couponId: unknown;
  couponName: unknown;
}

interface ChannelFact {
  channelId: unknown;
  channelName: unknown;
  feeRate: unknown;
  feeFixed: unknown;
}

/**
 * 按候选键取值。
 *
 * toLLM 会把 DTO 字段换成本地化标签（zh: 渠道ID / en: Channel ID），
 * 所以这里必须同时兼容原始字段名与标签名。只按 `id`/`name` 取会让
 * 渠道事实静默丢失，模型下一轮只能猜 channelId。
 */
function pick(item: any, keys: string[]): any {
  for (const key of keys) {
    if (item?.[key] !== undefined && item[key] !== null) return item[key];
  }
  return undefined;
}

function couponList(data: any): CouponFact[] {
  const list: any[] = Array.isArray(data)
    ? data
    : Array.isArray(data?.coupons)
      ? data.coupons
      : Array.isArray(data?.list)
        ? data.list
        : [];
  return list
    .slice(0, MAX_LIST_ITEMS)
    .map(
      (item: any): CouponFact => ({
        couponId: pick(item, [
          'couponId',
          'id',
          '优惠券模板 ID',
          'Coupon ID',
        ]),
        couponName: pick(item, [
          'couponName',
          'name',
          '优惠券名称',
          'Coupon Name',
        ]),
      }),
    )
    .filter((item: CouponFact) => Boolean(item.couponId));
}

function channelList(data: any): ChannelFact[] {
  const list: any[] = Array.isArray(data) ? data : [];
  return list
    .slice(0, MAX_LIST_ITEMS)
    .map(
      (channel: any): ChannelFact => ({
        channelId: pick(channel, ['id', 'channelId', '渠道ID', 'Channel ID']),
        channelName: pick(channel, [
          'name',
          'channelName',
          '渠道名称',
          'Channel Name',
        ]),
        feeRate: pick(channel, ['feeRate', '手续费率', 'Fee Rate']),
        feeFixed: pick(channel, ['feeFixed', 'fee', '手续费', 'Fee']),
      }),
    )
    .filter((channel: ChannelFact) => channel.channelId !== undefined);
}

/**
 * 把一次 agent 循环里的成功工具调用压成少量可注入事实。
 * 没有可提取事实时返回 null。
 */
export function collectToolFacts(
  calls: ToolCallInfo[] | null | undefined,
): Record<string, unknown> | null {
  if (!calls || calls.length === 0) return null;

  const facts: Record<string, unknown> = {};

  for (const call of calls) {
    const parsed = parseResult(call.result);
    if (!parsed?.ok) continue;

    switch (call.name) {
      case 'getClaimableCoupons': {
        const coupons = couponList(parsed.data);
        if (coupons.length > 0) facts.claimableCoupons = coupons;
        break;
      }
      case 'getUserCoupons': {
        const coupons = couponList(parsed.data);
        if (coupons.length > 0) facts.userCoupons = coupons;
        break;
      }
      case 'getPaymentChannels': {
        const channels = channelList(parsed.data);
        if (channels.length > 0) facts.withdrawChannels = channels;
        break;
      }
      case 'getWalletBalance': {
        if (parsed.data && typeof parsed.data === 'object') {
          facts.walletBalance = parsed.data;
        }
        break;
      }
      default:
        break;
    }
  }

  return Object.keys(facts).length > 0 ? facts : null;
}
