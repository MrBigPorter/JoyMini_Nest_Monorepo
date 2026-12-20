import { PaginationParams } from '@/api/types';
import {
  BalanceTypeValue,
  KycStatus,
  RelatedType,
  TransactionStatusValue,
  TransactionTypeValue,
  WithdrawStatus,
} from '@/lib/shared-wrapper';
import type { Locale } from '@/lib/shared-wrapper';
import type { components } from './generated-api';

export type Language = Locale;
export type Theme = 'light' | 'dark';

export type UserRole = 'admin' | 'editor' | 'viewer';

export interface dateRange {
  from: string;
  to: string;
}

/**
 * 与后端 AdminTokenPairDto 结构完全一致，直接复用生成类型。
 * 其余 DTO 与视图模型存在字段差异，按 design D4 在各页面迁移时映射。
 */
export type Tokens = components['schemas']['AdminTokenPairDto'];

export interface AdminUser {
  id: string;
  username: string;
  roleId: string;
  roleName: string;
  lastLoginAt: number;
  role: string;
  status: number;
  realName: string;
}

export type AdminCreateUser = Pick<AdminUser, 'username' | 'role'> & {
  realName?: AdminUser['realName'];
  password?: string;
};

export type AdminUpdateUser = Pick<AdminUser, 'role' | 'status'> & {
  password: string;
};

export type AdminUpdatePassword = { password: string };

export interface LoginResponse {
  tokens: Tokens;
  userInfo: AdminUser;
}

export interface User {
  id: string;
  nickname: string;
  avatar: string;
  phone: string;
  email?: string;
  vipLevel: number;
  realBalance: number;
  coinBalance: number;
  kycStatus: 0 | 1 | 2 | 4; // 0:None, 1:Pending, 2:Failed, 4:Verified
  kycImages?: { front: string; back: string; holding: string };
  joinDate: string;
  status: 'active' | 'banned';
  banReason?: string;
  inviterId?: string; // Who invited this user
}

// 1. 定义赠品配置的结构 (对应后端的 bonusConfig JSON)
export interface BonusConfig {
  bonusItemName: string;
  bonusItemImg?: string;
  winnerCount: number;
  allowRobot?: boolean;
}

// 2. 更新商品列表/详情返回类型
export interface Product {
  treasureId: string;
  treasureName: string;
  productName?: string; // 后端 DTO 里是可选的
  costAmount: number;
  unitAmount: number;

  marketAmount?: number; // 划线价/原价
  soloAmount?: number; // 单买价

  enableRobot?: boolean;
  robotDelay?: number;
  leaderBonusType?: number;

  // 库存相关
  seqShelvesQuantity: number;
  seqBuyQuantity: number;
  buyQuantityRate: number;

  treasureCoverImg: string;
  state: number;
  createdAt: number;
  updatedAt: number;
  desc: string;
  ruleContent?: string;

  categories: (Pick<Category, 'id' | 'name'> & {
    categoryId: number;
  })[];

  // --- [新增] 物流与拼团配置 (对应 TreasureResponseDto) ---
  shippingType?: number; // 1-实物 2-无需物流
  weight?: number; // 重量

  groupSize?: number; // 成团人数
  groupTimeLimit?: number; // 成团时效(秒)

  bonusConfig?: BonusConfig; // 赠品配置对象

  // --- [新增] 预售时间 ---
  salesStartAt?: number; // 时间戳
  salesEndAt?: number; // 时间戳
}

export type ProductListParams = PaginationParams & {
  treasureName?: string;
  categoryId?: number;
  filterType?: string;
};

// 3. 更新创建商品参数类型 (对应 CreateTreasureDto)
export interface CreateProduct {
  treasureName: string;
  costAmount: number;
  unitAmount: number;
  seqShelvesQuantity?: number;

  categoryIds: number[];
  treasureCoverImg: string;
  blurhash?: string;
  desc?: string;
  ruleContent?: string;

  // --- [新增] 必须加这些，否则前端表单的数据传不过去 ---
  shippingType?: number;
  weight?: number;
  marketAmount?: number;
  soloAmount?: number;
  enableRobot?: boolean;
  robotDelay?: number;
  leaderBonusType?: number;

  groupSize?: number;
  groupTimeLimit?: number;

  // 注意：后端接收的是 bonusConfig JSON 对象，而不是扁平的字段
  bonusConfig?: BonusConfig;

  // 时间传给后端通常是时间戳 (number) 或 ISO 字符串，看你后端 Transform
  // 根据之前的后端代码，我们没做特定转换，所以传 number (时间戳) 最稳
  salesStartAt?: number;
  salesEndAt?: number;
}
export interface ActSection {
  id: string; // "1"
  key: string; // "home_new_arrival"
  title: string; // "New Arrival"
  imgStyleType: number; // 1
  status: number; // 1
  sortOrder: number; // 0
  startAt: number; // 0 -> 时间戳（ms / s，看你的实现）
  endAt: number; // 0 -> 时间戳（ms / s）
  limit: number; // 10
}

export type createActSectionPayload = Omit<
  ActSection,
  'id' | 'sortOrder' | 'endAt' | 'startAt'
> & {
  startAt?: Date;
  endAt?: Date;
};

export interface ActSectionListParams extends PaginationParams {
  title?: string;
  key?: string;
  status?: number;
}

export interface actSectionWithProducts extends ActSection {
  items: Partial<Product>[];
  categories: Partial<Category>[];
}

export interface actSectionBindProducts {
  treasureIds: string[];
}

// 基础实体
export interface PaymentChannel {
  id: number;

  // 核心配置
  code: string; // "PH_GCASH", "PH_PAYMAYA"
  name: string; // "GCash"
  icon: string; // URL
  type: number; // 1=充值(Money In), 2=提现(Money Out)

  // 金额限制
  minAmount: number;
  maxAmount: number;

  // 充值专用：快捷金额卡片 (后端 JSON -> 前端 number[])
  fixedAmounts?: number[];

  // 提现专用：手续费
  feeFixed: number; // 固定手续费
  feeRate: number; // 费率 (0.02)

  // 控制开关
  isCustom: boolean; // 是否允许自定义输入
  sortOrder: number; // 排序
  status: number; // 1=启用 0=禁用 2=维护

  createdAt: number; // 时间戳
}

// 创建/更新参数
// Omit 掉系统自动生成的字段
export type CreatePaymentChannelPayload = Omit<
  PaymentChannel,
  'id' | 'createdAt'
> & {
  // 覆盖一下可选属性，表单提交时可能某些字段是可选的
  fixedAmounts?: number[];
};

// 列表查询参数
export interface PaymentChannelListParams extends PaginationParams {
  name?: string;
  type?: number; // 筛选充值或提现
  status?: number; // 筛选状态
}

// Banner 广告位
export interface Banner {
  /** 唯一 ID */
  id: string;

  /** 标题，如：Summer Sale */
  title: string;

  /** banner 图片地址 */
  bannerImgUrl: string;

  /** Blurhash placeholder for the banner image */
  blurhash?: string;

  /** 文件类型：1 = 图片，2 = 视频（具体按你后端约定） */
  fileType: number;

  /** Banner 分类：比如 首页、活动页等（枚举值） */
  bannerCate: number;

  /** 跳转类型：1 = H5 链接，2 = 原生页 等 */
  jumpCate: number;

  /** 跳转链接或路由 */
  jumpUrl: string;

  /** 排序值，越小越靠前 */
  sortOrder: number;

  /** 状态：1 = 启用，0 = 禁用 等 */
  state: number;

  /** 活动开始时间，Unix 时间戳（秒） */
  activityAtStart: number;

  /** 活动结束时间，Unix 时间戳（秒） */
  activityAtEnd: number;

  /** 创建时间，Unix 时间戳（秒） */
  createdAt: number;

  /** 关联的标题 ID（如果有的话） */
  relatedTitleId?: string;
}

export type CreateBannerPayload = Omit<Banner, 'id' | 'createdAt' | 'state'>;

export type BannerListParams = PaginationParams & {
  title?: string;
  bannerCate?: number;
  state?: number;
};

export interface Category {
  id: number;
  name: string;
  nameEn: string;
  icon: string;
  sortOrder: number;
  state: number;
  productCount: number;
}

export interface Coupon {
  id: string;
  couponName: string;
  couponCode?: string;
  couponType: 1 | 2 | 3;
  discountType: 1 | 2;

  discountValue: string;
  maxDiscount?: string;
  minPurchase: string;

  issuedQuantity?: number;
  totalQuantity: number;
  status: number;
  validType: 1 | 2;
  issueType: 1 | 2 | 3 | 4;
  perUserLimit: number;
  validDays?: number;

  validStartAt: number;
  validEndAt: number;
  createdAt: number;
}

export type CouponListParams = PaginationParams & {
  keyword?: string;
  status?: number;
  couponType?: number;
};

export interface CreateCouponPayload extends Omit<
  Coupon,
  | 'discountValue'
  | 'minPurchase'
  | 'id'
  | 'status'
  | 'issuedQuantity'
  | 'createdAt'
  | 'validEndAt'
  | 'validStartAt'
  | 'maxDiscount'
> {
  discountValue: number;
  minPurchase: number;
  validStartAt?: Date;
  validEndAt?: Date;
  maxDiscount?: number;
}

export type UpdateCouponPayload = Partial<
  Pick<CreateCouponPayload, 'couponName' | 'validEndAt' | 'totalQuantity'>
>;

export type TransactionSearchForm = {
  userId: string;
  type: string;
  startDate: string;
  endDate: string;
  transactionNo: string;
};

export type TransactionsListParams = PaginationParams &
  Partial<TransactionSearchForm>;

export interface WalletTransaction {
  id: string;
  transactionNo: string; // 流水号
  userId: string;

  amount: string; // 金额 (后端转为 string 防止精度丢失)
  beforeBalance: string; // 变动前
  afterBalance: string; // 变动后

  balanceType: BalanceTypeValue;
  transactionType: TransactionTypeValue;
  status: TransactionStatusValue;

  relatedId?: string;
  relatedType?: RelatedType | string; // 关联业务类型

  description: string;
  remark?: string;

  createdAt: number; // 时间戳 (后端 @DateToTimestamp)
  updatedAt?: number;

  user?: Pick<User, 'nickname' | 'avatar' | 'phone'>;
}

export interface WithdrawOrder {
  withdrawId: string;
  withdrawNo: string;
  userId: string;

  // 金额相关
  withdrawAmount: string; // 申请金额
  feeAmount: string; // 手续费
  actualAmount: string; // 实际打款

  withdrawStatus: WithdrawStatus;

  // 渠道相关 (后端映射过的字段)
  withdrawMethod: number;
  bankName?: string;
  channelCode?: string;

  // 账户信息
  withdrawAccount: string;
  accountName: string; // 户名

  // 审核相关
  auditResult?: string;
  rejectReason?: string;
  auditorId?: string;

  // 三方信息
  thirdPartyOrderNo?: string;

  // 时间
  createdAt: number;
  appliedAt: number;
  completedAt?: number;

  // 用户信息
  user?: {
    nickname: string;
    phone: string;
    avatar?: string;
  };
}

export interface WithdrawSearchForm {
  keyword: string; // 搜索: 单号/手机/昵称/ID
  status: string;
  startDate: string;
  endDate: string;
  dateRange?: dateRange;
}

export interface WithdrawListParams
  extends PaginationParams, Partial<WithdrawSearchForm> {}

export interface ManualAdjustPayload {
  userId: string;
  actionType: number; // 1=加币, 2=扣币 (Direction Enum)
  balanceType: number; // 1=现金, 2=金币 (BalanceType Enum)
  amount: number; // 输入时通常是 number
  remark: string;
}

export interface AuditWithdrawPayload {
  withdrawId: string;
  status: WithdrawStatus; // 只能是 SUCCESS (2) 或 REJECTED (5)
  remark: string;
}

export interface ActivityZone {
  id: string;
  title: string;
  description: string;
  startTime: string;
  endTime: string;
  active: boolean;
}

export interface RechargePlan {
  id: string;
  amount: number;
  bonus: number;
  tag?: string;
}

export interface RechargeSearchForm {
  keyword: string; // 搜索: 单号/手机/昵称/ID
  status: string;
  startDate: string;
  endDate: string;
  dateRange?: dateRange;
}

export type RechargeListParams = PaginationParams & Partial<RechargeSearchForm>;

export interface RechargeOrder {
  rechargeId: string;
  rechargeNo: string;

  /** 充值金额 (字符串格式) */
  rechargeAmount: string;

  /** 充值状态: 1-Pending, 2-Processing, 3-Success, 4-Failed, 5-Canceled */
  rechargeStatus: number;

  /** 支付方式: 1-GCash, 2-PayMaya, 3-Bank, 4-Card */
  paymentMethod: number;

  /** 支付渠道 */
  paymentChannel: string;

  /** 第三方单号 (可选) */
  thirdPartyOrderNo?: string;

  /** 创建时间戳 (毫秒) */
  createdAt: number;

  paidAt?: number;

  /** 用户信息 */
  user: Pick<User, 'phone' | 'nickname'>;
}

export interface Withdrawal {
  id: string;
  user: { id: string; name: string; avatar: string };
  amount: number;
  fee: number;
  method: 'GCash' | 'PayMaya' | 'Bank';
  accountNo: string;
  status: 'pending' | 'approved' | 'rejected';
  date: string;
}

export interface Transaction {
  id: string;
  transactionNo: string;
  user: { id: string; name: string };
  type: 'deposit' | 'withdraw' | 'buy' | 'win' | 'refund' | 'bonus';
  amount: number;
  balanceBefore: number;
  balanceAfter: number;
  date: string;
}

export interface FinanceStatistics {
  pendingWithdraw: string;
  totalDeposit: string;
  totalWithdraw: string;
  depositTrend: string;
  withdrawTrend: string;
}

export interface Order {
  orderId: string;
  orderNo: string;
  originalAmount: number;
  finalAmount: number;
  couponAmount: number;
  coinAmount: number;
  buyQuantity: number;
  unitPrice: number;
  orderStatus: number;
  paidAt: number;
  createdAt: number;
  user: OrderUser;
  treasure: OrderTreasure;
}

export interface OrderUser {
  id: string;
  nickname: string;
  phone: string;
}

export interface OrderTreasure {
  treasureId: string;
  treasureName: string;
  treasureCoverImg: string;
}

// output to API query parameters
export interface OrderListParams extends PaginationParams {
  keyword?: string;
  // 1=Pending; 2=Processing; 3=Paid; 4=Cancelled; 5=Refunded; 6=Wait Group; 7=Ready to Ship; 8=Shipped; 9=Completed
  orderStatus?: number;
}

// input to search form component
export type OrderSearchForm = {
  keyword: string;
  orderStatus: string;
};

export interface AddressResponse {
  addressId: string;
  userId: string;
  userNickname?: string;
  contactName: string;
  firstName: string;
  lastName: string;
  phone: string;
  province: string;
  city: string;
  barangay: string;
  fullAddress: string;
  isDefault: number;
  createdAt: number;

  provinceId?: number;
  cityId?: number;
  barangayId?: number;
}

export interface AddressSeahFormInput {
  keyword: string;
  userId: string;
  province: string;
}

export interface QueryListAddressParams
  extends PaginationParams, Partial<AddressSeahFormInput> {}

export interface UpdateAddress {
  firstName?: string;
  lastName?: string;
  phone?: string;
  fullAddress?: string;
  isDefault?: number;
  provinceId?: number;
  cityId?: number;
  barangayId?: number;
}

export interface Province {
  provinceId: number;
  provinceName: string;
}

export interface City {
  cityId: number;
  cityName: string;
  postalCode: string;
}

export interface Barangay {
  barangayId: number;
  barangayName: string;
}

// 新增：OCR 原始数据的类型定义
// 用于在审核界面做 "用户填写的 vs 机器识别的" 对比
export interface KycOcrData {
  name?: string; // OCR 识别的全名
  idNumber?: string; // OCR 识别的证件号
  birthday?: number | string; // OCR 识别的生日
  gender?: string; // OCR 识别的性别
  expiryDate?: string | null;

  // 还可以包含风控字段
  fraudScore?: number;
  isSuspicious?: boolean;
  faceMatched?: boolean;
}

export interface KycRecord {
  id: string;
  userId: string;

  // 关联用户信息
  user?: {
    nickname?: string;
    phone?: string;
    avatar?: string; // 可能会用到头像
  };

  kycStatus: KycStatus; // 0, 1, 2, 3, 4 ...

  // 证件信息
  idType: number; // 证件类型 ID
  idNumber?: string; // 用户填写的证件号
  realName?: string; // 用户填写的真实姓名

  // 补充字段 (用于 UI 展示)
  birthday?: string | number; // 用户填写的生日
  gender?: string; // 用户填写的性别
  countryCode?: string; // 国家代码

  // 证据图片 (注意：这里已经是签名后的 URL)
  idCardFront?: string;
  idCardBack?: string;
  faceImage?: string;

  // 活体检测
  livenessScore?: number; // 0-100 分数
  videoUrl?: string; // 活体视频地址

  ocrRawData?: KycOcrData;

  // 审核结果
  rejectReason?: string; // 拒绝主要原因
  auditResult?: string; // 审核员备注 (Remark)
  auditorId?: string; // 审核员 ID
  auditorName?: string; // 审核员名字 (可选)

  // 时间字段 (建议统一格式，通常 API 返回 ISO 字符串)
  submittedAt?: string;
  auditedAt?: string | number; // 兼容时间戳或字符串
  createdAt?: string | number;
  updatedAt?: string | number;
}

// 1. 新增：管理员手动创建 KYC 的参数
export interface AdminCreateKycParams {
  userId: string; // 必填
  realName: string; // 必填
  idNumber: string; // 必填
  idType?: number; // 选填 (默认1)
  idCardFront?: string; // 选填 (图片URL)
  idCardBack?: string; // 选填
  faceImage?: string; // 选填
  remark?: string; // 选填 (备注)
}

// 2. 新增：管理员修改 KYC 的参数 (部分更新)
// 使用 Partial 让所有字段变可选，但排除 remark 单独定义
export interface AdminUpdateKycParams extends Partial<
  Omit<AdminCreateKycParams, 'userId'>
> {
  remark?: string; // 修改原因
}

export interface KycRecordListParams {
  page?: number;
  pageSize?: number;
  userId?: string;
  kycStatus?: number;
  startDate?: string;
  endDate?: string;
  dateRange?: dateRange;
}

export interface AuditKycParams {
  action: 'APPROVE' | 'REJECT' | 'NEED_MORE';
  remark: string;
}

/** 钱包信息 */
export interface ClientUserWallet {
  realBalance: string; // 现金余额 (对应 @DecimalToString)
  coinBalance: string; // 金币余额 (对应 @DecimalToString)
}

/** 登录日志 */
export interface ClientUserLoginLog {
  loginTime: number; // 登录时间戳 (对应 @DateToTimestamp)
  loginIp: string;
  loginDevice: string;
  createdAt: number; // 创建时间戳
}

/** 设备信息 */
export interface ClientUserDevice {
  id: string; // 记录ID
  deviceId: string; // 硬件指纹
  deviceModel: string;
  lastActiveAt: number; // 最后活跃时间戳
  ipAddress: string;
  isBanned: boolean; // 是否拉黑
  banReason?: string;
}

/** 用户列表项 (ListItem) */
export interface ClientUserListItem {
  id: string;
  nickname: string;
  phone: string;
  avatar: string;
  vipLevel: number;
  kycStatus: number; // 0-未认证 1-审核中 4-已认证
  inviteCode: string;
  createdAt: number; // 注册时间戳
  lastLoginAt: number; // 最后登录时间戳
  status: number; // 0-冻结 1-正常
  wallet: ClientUserWallet;
}

/** 用户详情 (Detail) */
export interface ClientUserDetail extends ClientUserListItem {
  loginLogs: ClientUserLoginLog[];
  devices: ClientUserDevice[];
}

/** 查询用户列表参数 */
export interface QueryClientUserParams {
  page: number;
  pageSize: number;
  phone?: string;
  userId?: string;
  kycStatus?: number;
  status?: number;
  startTime?: string; // ISO 日期字符串 (对应 @IsDateString)
  endTime?: string; // ISO 日期字符串
  dateRange?: dateRange;
}

/** 更新用户状态请求 */
export interface UpdateUserStatusParams {
  status: 0 | 1; // 0-冻结, 1-正常
  remark?: string;
}

/** 拉黑设备请求 */
export interface BanDeviceParams {
  deviceId: string;
  reason: string;
}

export interface Banner {
  id: string;
  title: string;
  image: string;
  position: 'home' | 'activity';
  status: 'active' | 'inactive';
}

export interface DashboardStats {
  totalRevenue: number;
  activeUsers: number;
  newOrders: number;
  pendingIssues: number;
}

export interface TreasureGroup {
  id: string;
  product: { id: string; name: string; image: string };
  creator: { id: string; name: string; avatar: string };
  currentSize: number;
  targetSize: number;
  status: 'active' | 'completed' | 'failed';
  createdAt: string;
  expiresAt: string;
}

// ── Real API types for Group Buying Management ──────────────────────────────

export interface AdminGroupUser {
  id: string;
  nickname: string | null;
  avatar: string | null;
}

export interface AdminGroupMember {
  isOwner: number; // 1 = owner, 0 = member
  joinedAt: number; // ms timestamp
  user: AdminGroupUser;
}

export interface AdminGroupTreasurePreview {
  treasureId: string;
  treasureName: string;
  treasureCoverImg: string;
  unitAmount: number;
}

export interface AdminGroupItem {
  groupId: string;
  treasureId: string;
  treasure?: AdminGroupTreasurePreview;
  groupStatus: number; // 1=ACTIVE 2=SUCCESS 3=FAILED
  currentMembers: number;
  maxMembers: number;
  expireAt: number; // ms timestamp
  updatedAt: number; // ms timestamp
  creator: AdminGroupUser;
  members: AdminGroupMember[];
}

export interface AdminGroupDetail {
  groupId: string;
  groupStatus: number;
  currentMembers: number;
  maxMembers: number;
  expireAt: number;
  treasure: AdminGroupTreasurePreview;
  members: AdminGroupMember[];
}

export interface AdminGroupListParams {
  page?: number;
  pageSize?: number;
  treasureId?: string;
  status?: number;
  includeExpired?: boolean;
}

export interface SignInRule {
  id?: string;
  day: number;
  rewardType: 'coin' | 'coupon' | 'cash';
  amount: number;
  couponId?: string;
}

export interface GrowthRule {
  id: string;
  type: 'register' | 'invite' | 'join_group';
  rewardType: 'coin' | 'coupon' | 'cash';
  amount: number;
  couponId?: string;
  isActive: boolean;
}

// --- USER DETAIL EXTENSIONS ---

export interface BettingRecord {
  id: string;
  gameName: string;
  roundId: string;
  amount: number;
  status: 'win' | 'loss' | 'pending';
  payout: number;
  date: string;
}

export interface LoginLog {
  id: string;
  ip: string;
  device: string;
  location: string;
  date: string;
  status: 'success' | 'failed';
}

export interface ReferralUser {
  id: string;
  nickname: string;
  joinDate: string;
  totalContribution: number; // Commission earned from this user
}

// --- OPERATIONS TYPES ---

/** @deprecated Use LuckyDrawActivity instead */
export interface LotteryDraw {
  id: string;
  product: { id: string; name: string; image: string };
  totalShares: number;
  fillRate: number; // 0-100
  status: 'pending' | 'calculating' | 'completed';
  winner?: { id: string; name: string; code: string };
  hash?: string;
  drawTime?: string;
}

export interface VipTier {
  level: number;
  name: string;
  threshold: number; // Amount needed to reach this level
  benefits: string[];
  color: string;
}

export interface SystemNotification {
  id: string;
  title: string;
  message: string;
  target: 'all' | 'vip' | 'individual';
  sentCount: number;
  date: string;
  status: 'sent' | 'scheduled';
}

// --- ACTIVITY CONFIG TYPES ---

export interface ActivityPrize {
  id: string;
  type: 'product' | 'coupon' | 'coin' | 'balance' | 'empty';
  name: string;
  image: string;
  value?: string | number; // Product ID, Coupon ID, or Amount
  probability: number; // 0-100%
  stock: number;
  displayIndex: number;
  sortOrder: number;
}

export interface ActivityRule {
  costType: 'coin' | 'balance' | 'free';
  costAmount: number;
  dailyLimit: number; // 0 for unlimited
  totalLimit: number;
  minVipLevel: number;
}

/** @deprecated Use LuckyDrawActivity instead */
export interface LotteryActivity {
  id: string;
  name: string;
  coverImage: string;
  template: 'wheel' | 'box' | 'grid';
  startTime: string;
  endTime: string;
  status: 'active' | 'draft' | 'ended';
  prizes: ActivityPrize[];
  rules: ActivityRule;
  sortOrder: number;
}

// --- ADMIN SECURITY TYPES ---

export interface Role {
  id: string;
  name: string;
  permissions: string[]; // e.g. "user.read", "finance.write"
  description: string;
}

export interface AdminUser {
  id: string;
  username: string;
  roleId: string;
  roleName: string;
  status: number;
  lastLogin: string;
  lastLoginIp: string;
}

/** @deprecated 使用 AdminOperationLog 替代 */
export interface OperationLog {
  id: string;
  adminName: string;
  action: string; // e.g., "Updated User Balance"
  target: string; // e.g., "User: 1001"
  ip: string;
  date: string;
}

/**
 * 操作日志审计 — 对应 Prisma AdminOperationLog 模型
 */
export interface AdminOperationLog {
  id: string;
  createdAt: string;
  adminId: string | null;
  /** 操作时记录的管理员用户名（历史快照） */
  adminName: string;
  /** 模块名称，e.g. "users", "orders", "products" */
  module: string;
  /** 操作类型，e.g. "LOGIN", "CREATE", "UPDATE", "DELETE" */
  action: string;
  /** 操作详情 / 备注 */
  details: string | null;
  /** 请求 IP */
  requestIp: string | null;
  /** 请求链路 ID（可为空） */
  requestId?: string | null;
  /** 来源标识：治理操作走 operation-log，流程绑定走 flow-binding */
  source?: 'operation-log' | 'flow-binding';
  /** 归一化操作者（与 flow 审计同构） */
  actor?: { id: string | null; name: string };
  /** 以下字段从 details 解析，解析失败为 null 且保留原始 details */
  target?: string | null;
  from?: string | number | null;
  to?: string | number | null;
  reason?: string | null;
  /** 关联的管理员用户（JOIN 查询） */
  admin?: {
    id: string;
    username: string;
    realName: string | null;
  };
}

/**
 * 操作日志列表查询参数
 */
export interface AdminOperationLogListParams {
  page?: number;
  pageSize?: number;
  /** 按管理员 ID 过滤 */
  adminId?: string;
  /** 模块白名单（命中任一）；数组或逗号分隔字符串 */
  module?: string[] | string;
  /** 按操作类型过滤，e.g. "CREATE"，传 "ALL" 或不传表示全部 */
  action?: string;
  /** 目标对象过滤：匹配 details 中的 target（如文档 id、会话 id） */
  target?: string;
  /** 请求链路 ID 精确匹配 */
  requestId?: string;
  /** 关键词搜索（匹配 adminName / details / module） */
  keyword?: string;
  /** 开始日期，ISO 字符串，e.g. "2026-01-01" */
  startDate?: string;
  /** 结束日期，ISO 字符串，e.g. "2026-12-31" */
  endDate?: string;
}

/** 审计分面里的单个取值及计数 */
export interface AuditFacetValue {
  value: string;
  count: number;
}

/** module+action 组合计数，供 action 联动 */
export interface AuditFacetPair {
  module: string;
  action: string;
  count: number;
}

/** GET /v1/admin/operation-logs/facets 返回结构 */
export interface AuditFacets {
  from: string;
  to: string;
  days: number;
  modules: AuditFacetValue[];
  actions: AuditFacetValue[];
  pairs: AuditFacetPair[];
}

// --- CONTENT CMS TYPES ---

export interface Article {
  id: string;
  title: string;
  slug: string;
  category: 'announcement' | 'guide' | 'news';
  status: 'published' | 'draft' | 'scheduled';
  author: string;
  publishDate: string;
  publishedAt: string;
  views: number;
  readTime: number;
  tags: string[];
  comments: number;
}

export interface Faq {
  id: string;
  question: string;
  answer: string;
  category: string;
  sortOrder: number;
}

// --- DATA ANALYTICS TYPES ---

export interface FunnelData {
  stage: string;
  users: number;
  rate: number; // Conversion rate from previous step
  dropOff: number;
}

export interface ProductMetric {
  id: string;
  name: string;
  salesVolume: number; // X-axis
  profitMargin: number; // Y-axis
  revenue: number; // Bubble size
  category: string;
}

export interface CohortData {
  date: string; // e.g., "Jan 2024"
  users: number; // Initial users
  retention: number[]; // Array of percentages for month 0, 1, 2...
}

// --- SERVICE CENTER TYPES ---

export interface WorkOrder {
  id: string;
  ticketNo: string;
  user: { id: string; name: string; avatar: string };
  subject: string;
  message: string;
  status: 'open' | 'pending' | 'resolved' | 'closed';
  priority: 'low' | 'medium' | 'high';
  createdAt: string;
  replies: { sender: 'user' | 'support'; message: string; time: string }[];
}

// --- STATS / ANALYTICS TYPES ---

/**
 * GET /v1/admin/stats/overview 返回结构
 */
export interface StatsOverview {
  users: {
    total: number;
    today: number;
    thisMonth: number;
  };
  orders: {
    total: number;
    today: number;
    paid: number;
  };
  revenue: {
    /** 累计订单收入（Decimal 字符串） */
    total: string;
    /** 今日订单收入 */
    today: string;
  };
  finance: {
    /** 累计充值成功金额 */
    totalDeposit: string;
    /** 待审核提现笔数 */
    pendingWithdrawCount: number;
    /** 待审核提现总金额 */
    pendingWithdrawAmount: string;
  };
}

/**
 * GET /v1/admin/stats/trend 返回结构
 */
export interface StatsTrend {
  orders: Array<{
    date: string; // "YYYY-MM-DD"
    count: number;
    revenue: string; // Decimal 字符串
  }>;
  users: Array<{
    date: string;
    count: number;
  }>;
}

/**
 * GET /v1/admin/user/roles-summary — 单个角色汇总
 */
export interface RoleSummaryItem {
  role: string;
  nameEn: string;
  nameZh: string;
  description: string;
  /** 活跃用户人数 */
  userCount: number;
  /** 权限字符串列表，e.g. ["user_management:view_user", ...] */
  permissions: string[];
  /** 权限按模块分组 { "用户管理": ["view_user", "ban_user"], ... } */
  permissionsByModule: Record<string, string[]>;
}

// ─── Notification / Push ─────────────────────────────────────────────────────

export interface AdminPushLog {
  id: string;
  createdAt: string;
  adminId: string;
  adminName: string;
  /** broadcast | targeted */
  type: 'broadcast' | 'targeted';
  targetUserId?: string;
  title: string;
  body: string;
  extraData?: Record<string, unknown>;
  /** sent | failed */
  status: 'sent' | 'failed';
  successCount: number;
  failureCount: number;
}

export interface DeviceStats {
  total: number;
  android: number;
  ios: number;
  web: number;
  activeInLast7Days: number;
}

export interface QueryPushLogParams {
  page?: number;
  pageSize?: number;
  type?: string;
  keyword?: string;
  startDate?: string;
  endDate?: string;
}

export interface SendBroadcastPayload {
  title: string;
  body: string;
  extraData?: Record<string, unknown>;
}

export interface SendTargetedPayload {
  targetUserId: string;
  title: string;
  body: string;
  extraData?: Record<string, unknown>;
}

// ─── IM / Chat Moderation ─────────────────────────────────────────────────────

export type ConversationType = 'GROUP' | 'DIRECT' | 'SUPPORT' | 'BUSINESS';

export interface ChatConversationMember {
  userId: string;
  nickname: string | null;
  avatar: string | null;
  role: string;
}

export interface ChatConversation {
  id: string;
  type: ConversationType;
  name: string | null;
  status: number; // 1=正常 2=已关闭
  handlerId: string | null;
  handoffState?: 'AI_ACTIVE' | 'WAITING_HUMAN' | 'HUMAN_ACTIVE' | 'CLOSED';
  handlerName?: string | null;
  /** 自动回 AI 的时间戳（epoch ms）；null 表示不自动回 */
  autoReturnAt?: number | null;
  transferReason?: string | null;
  /** 转人工排队秒数；非待接入会话为 null */
  waitingSeconds?: number | null;
  /** 排队起点（epoch ms）；与 waitingSeconds 同源，供前端实时重算等待时长 */
  waitingSince?: number | null;
  lastMsgContent: string | null;
  lastMsgTime: number;
  lastMsgSeqId: number;
  /** 会话流量来源，如 simulation_support_v1 */
  trafficSource?: string | null;
  memberCount: number;
  members: ChatConversationMember[];
}

export interface ChatMessage {
  id: string;
  seqId: number;
  content: string;
  type: number; // 0=text 1=image 2=audio 3=video 99=system
  isRecalled: boolean;
  createdAt: number;
  meta: Record<string, unknown> | null;
  senderId: string | null;
  sender: { id: string; nickname: string; avatar: string | null } | null;
  isSystem: boolean;
  /** 消息角色：user | assistant（AI 回复为 assistant） */
  role?: string;
  /** 消息来源：user | ai（AI 回复为 ai） */
  source?: string;
  /** 撤回前原文：仅管理端返回，用户侧不可见（null/缺失） */
  recalledContent?: string | null;
  /** 撤回人（管理员 ID） */
  recalledBy?: string | null;
  /** 撤回时间（毫秒时间戳） */
  recalledAt?: number | null;
}

export interface QueryConversationsParams {
  page?: number;
  pageSize?: number;
  type?: ConversationType;
  keyword?: string;
  status?: number;
  /** awaiting=待接入；mine=我的；ai=AI 处理中 */
  queue?: 'awaiting' | 'mine' | 'ai' | 'callback';
}

export interface QueryMessagesParams {
  cursor?: number;
  pageSize?: number;
}

export interface AdminReplyPayload {
  content: string;
  /** 0=TEXT, 1=IMAGE, 2=AUDIO, 3=VIDEO, 5=FILE, 6=LOCATION */
  type?: number;
  meta?: Record<string, unknown>;
  agentName?: string;
}

export interface AdminUploadTokenResult {
  url: string;
  key: string;
  cdnUrl: string | null;
  isPrivate: boolean;
}

export interface CloseConversationPayload {
  reason?: string;
}

export interface AiFeedbackItem {
  id: string;
  conversationId: string;
  /** 触发该回答的用户提问（导出回放用） */
  input: string | null;
  /** 被评价的 AI 回答（列表回查补全，便于分诊） */
  answer?: string | null;
  messageId: string | null;
  userId: string | null;
  source: 'explicit' | 'implicit';
  verdict: 'correct' | 'incorrect' | null;
  errorType: string | null;
  signal: string | null;
  note: string | null;
  adminId: string | null;
  reviewStatus?: string | null;
  failureKind?: string | null;
  resolution?: string | null;
  ownerAdminId?: string | null;
  /** 认领者（与 ownerAdminId 同步，CAS 认领用） */
  claimedBy?: string | null;
  claimedAt?: string | null;
  /** 乐观并发版本；分诊/认领时回传，服务端不一致返回 409 */
  version?: number;
  linkedEvalCaseId?: string | null;
  traceId?: string | null;
  transferReason?: string | null;
  handlerId?: string | null;
  /** 会话流量分类；旧后端没有该字段时按未知处理 */
  trafficKind?: 'real' | 'sim' | 'acceptance';
  createdAt: string;
}

export type AiTrafficScope = 'business' | 'acceptance' | 'all';

export interface AiTrafficCounts {
  real: number;
  sim: number;
  acceptance: number;
}

export interface AiAnalysisScopeCounts {
  trafficScope: AiTrafficScope;
  included: {
    events: number;
    traces: number;
    conversations: number;
    byTraffic: AiTrafficCounts;
  };
  excluded: {
    events: number;
    draftsFiltered: number;
    traces: number;
    conversations: number;
    byTraffic: AiTrafficCounts;
  };
}

export interface AiProblemEventRow {
  id: string;
  occurredAt: string;
  windowStart: string;
  trafficScope: AiTrafficScope;
  type: string;
  severity: number;
  confidence: number;
  source: string;
  conversationId?: string | null;
  traceId?: string | null;
  intent?: string | null;
  status: string;
  metadata?: Record<string, unknown> | null;
}

export interface AiMetricWindowRow {
  id: string;
  windowStart: string;
  trafficScope: AiTrafficScope;
  metric: string;
  dimension: string;
  dimensionValue: string;
  numerator: number;
  denominator: number;
  value: number;
  sampleSize: number;
}

/** 分析窗口被排除的验收流量计数；旧 run 没有该字段。 */
export interface AiAnalysisMetricExclusion {
  acceptance: {
    events: number;
    draftsFiltered?: number;
    traces: number;
    conversations: number;
  };
  reason: string;
}

export interface AiProblemClusterRow {
  id: string;
  trafficScope: AiTrafficScope;
  signature: string;
  representativeText: string;
  count: number;
  severity: number;
  intent?: string | null;
  domain?: string | null;
  suggestedCause?: string | null;
  fixType?: string | null;
  status: string;
  ownerAdminId?: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface AiProblemClusterDetail extends AiProblemClusterRow {
  days: Array<{ day: string; count: number }>;
}

export interface AiAnalysisAlertRow {
  id: string;
  windowStart: string;
  metric: string;
  dimension: string;
  dimensionValue: string;
  value: number;
  baseline: number;
  sampleSize: number;
  severity: string;
  message: string;
  status: string;
  createdAt: string;
}

export interface AiAnalysisRunRow {
  id: string;
  jobType: string;
  windowStart: string;
  windowEnd: string;
  trafficScope: AiTrafficScope;
  status: string;
  startedAt: string;
  finishedAt?: string | null;
  processed: number;
  createdEvents: number;
  error?: string | null;
}

export interface AiOpsFeatures {
  feedbackUiEnabled: boolean;
  evalEnabled: boolean;
  /** 管理端一键触发子集回归；旧后端没有该字段时按关闭处理。 */
  evalTriggerEnabled?: boolean;
}

/** 配置项取值类型；由后端注册表声明，前端只按声明渲染控件。 */
export type AiConfigJsonValue = unknown[] | Record<string, unknown>;
export type AiConfigValue = boolean | number | string | AiConfigJsonValue;
export type AiConfigValueType =
  | 'boolean'
  | 'number'
  | 'string'
  | 'enum'
  | 'json';
export type AiConfigGroup =
  | 'switches'
  | 'security'
  | 'intent'
  | 'retrieval'
  | 'ingest'
  | 'support'
  | 'usage'
  | 'retention'
  | 'model'
  | 'eval'
  | 'session'
  | 'memory';
/** db=运营覆盖；env=环境变量兜底；default=注册表默认。 */
export type AiConfigSource = 'db' | 'env' | 'default';
/** runtime=热生效；restart=需重启进程。 */
export type AiConfigAppliesAt = 'runtime' | 'restart';

export interface AiConfigEntry {
  key: string;
  value: AiConfigValue;
  /** DB 版本号；无覆盖时为 0。 */
  version: number;
  source: AiConfigSource;
  /** 刷新失败时展示的是最后已知值。 */
  stale: boolean;
  highRisk: boolean;
  appliesAt: AiConfigAppliesAt;
  fetchedAt: number;
}

export interface AiConfigSchemaItem {
  key: string;
  group: AiConfigGroup;
  label: string;
  description: string;
  type: AiConfigValueType;
  defaultValue: AiConfigValue;
  env: string | null;
  fallback: 'env' | 'consumer';
  min: number | null;
  max: number | null;
  options: string[] | null;
  unit: string | null;
  /** 可写入的最低角色；读取不受限。 */
  minRole: 'ADMIN' | 'SUPER_ADMIN';
  requiresConfirm: boolean;
  highRisk: boolean;
  appliesAt: AiConfigAppliesAt;
}

export interface AiConfigWriteResult {
  key: string;
  value: AiConfigValue;
  version: number;
  previousValue: unknown;
  previousVersion: number;
  source: AiConfigSource;
  appliesAt: AiConfigAppliesAt;
}

export interface AiConfigVersionRow {
  id: string;
  key: string;
  version: number;
  value: AiConfigValue;
  /** update / rollback / reset */
  changeType: string;
  restoredFromVersion: number | null;
  reason: string | null;
  actorId: string | null;
  actorName: string | null;
  createdAt: string;
}

/** 会话属性定义；字段规则由后端注册表校验，前端只做预检提示。 */
export type SessionAttributeCategory =
  | 'recommendation'
  | 'order'
  | 'wallet'
  | 'coupon'
  | 'other';
export type SessionAttributeValueType = 'text' | 'number';

export interface SessionAttributeDef {
  key: string;
  label: string;
  category: SessionAttributeCategory;
  valueType: SessionAttributeValueType;
  description: string;
  examples: string[];
  maxChars: number;
}

export interface SessionAttributePreview {
  schema: SessionAttributeDef[];
  prompt: string;
  /** db=配置中心覆盖；default=代码默认值。 */
  source: 'db' | 'default';
  version: number;
}

/** 长期记忆键定义；空 schema = 自由抽取（与会话属性的「空=停止抽取」相反）。 */
export type MemoryKeyKind = 'preference' | 'fact';

export interface MemoryKeyDef {
  kind: MemoryKeyKind;
  key: string;
  label: string;
  description: string;
  examples: string[];
  /** 核心槽位：读取时无论相关度如何都常驻注入。 */
  core: boolean;
  /** 停用后不再抽取、不再注入，历史数据保留。 */
  enabled: boolean;
}

export type MemoryKeySchema = MemoryKeyDef[];
export type MemoryKeyPolicy = 'allow' | 'drop';

export interface MemoryKeyPreview {
  schema: MemoryKeySchema;
  policy: MemoryKeyPolicy;
  prompt: string;
  /** db=配置中心覆盖；env=环境变量兜底；default=代码默认值。 */
  source: 'db' | 'env' | 'default';
  version: number;
}

export interface AiFeedbackSummary {
  total: number;
  pending: number;
  /** 系统信号数；旧后端没有该字段时前端按 0 处理。 */
  signals?: number;
  /** 本汇总使用的流量口径；旧后端没有该字段时按业务口径处理 */
  traffic?: 'business' | 'real' | 'sim' | 'acceptance' | 'all';
  byFailureKind: Array<{ failureKind: string | null; count: number }>;
  byResolution: Array<{ resolution: string | null; count: number }>;
  /** 分诊状态计数；旧后端没有该字段时按未采集处理 */
  byReviewStatus?: Array<{ status: string | null; count: number }>;
}

export interface QueryAiFeedbackParams {
  source?: 'explicit' | 'implicit';
  signal?: string;
  errorType?: string;
  reviewStatus?: 'PENDING' | 'REVIEWED' | 'IGNORED';
  failureKind?: string;
  resolution?: string;
  /** TODO = 需要人判断；SIGNAL = 系统信号；不传 = 全部 */
  queue?: 'TODO' | 'SIGNAL';
  /** 流量口径；后端缺省 business（排除验收流量） */
  traffic?: 'business' | 'real' | 'sim' | 'acceptance' | 'all';
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

export interface CreateAiFeedbackPayload {
  conversationId: string;
  messageId?: string;
  userId?: string;
  verdict: 'correct' | 'incorrect';
  errorType?: string;
  note?: string;
}

export interface ChatMessagesResult {
  list: ChatMessage[];
  nextCursor: number | null;
  totalSeqId: number;
}

// ─── Support Channels ───────────────────────────────────────────────────────

export interface SupportChannelItem {
  id: string;
  name: string;
  description: string | null;
  botUserId: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  botUser: {
    id: string;
    nickname: string | null;
    avatar: string | null;
    isRobot: boolean;
  };
}

export interface QuerySupportChannelsParams {
  page?: number;
  pageSize?: number;
  keyword?: string;
  isActive?: boolean;
}

export interface SupportChannelsResult {
  list: SupportChannelItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface CreateSupportChannelPayload {
  id: string;
  name: string;
  description?: string;
  avatar?: string;
}

export interface UpdateSupportChannelPayload {
  name?: string;
  description?: string;
  avatar?: string;
}

// ─── Advertisement ────────────────────────────────────────────────────────────

export interface Advertisement {
  id: string;
  title: string | null;
  fileType: number; // 1=image 2=video
  img: string | null;
  videoUrl: string | null;
  adPosition: number; // 1=home-top 2=home-mid 3=category 4=detail
  sortOrder: number;
  jumpUrl: string | null;
  relatedId: string | null;
  jumpCate: number | null;
  startTime: number | null;
  endTime: number | null;
  status: number; // 0=disabled 1=enabled
  viewCount: number;
  clickCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface QueryAdsParams {
  page?: number;
  pageSize?: number;
  status?: number;
  adPosition?: number;
}

export interface CreateAdPayload {
  title?: string;
  fileType: number;
  img?: string;
  videoUrl?: string;
  adPosition: number;
  sortOrder?: number;
  jumpUrl?: string;
  relatedId?: string;
  jumpCate?: number;
  startTime?: string;
  endTime?: string;
  status?: number;
}

export type UpdateAdPayload = Partial<CreateAdPayload>;

// ─── Flash Sale ───────────────────────────────────────────────────────────────

export interface FlashSaleSession {
  id: string;
  title: string;
  startTime: number;
  endTime: number;
  status: number; // 1=active 0=inactive
  productCount: number;
}

export interface FlashSaleProduct {
  id: string;
  treasureId: string;
  flashStock: number;
  flashPrice: string;
  sortOrder: number;
  product: {
    treasureId: string;
    treasureName: string;
    unitAmount: string;
    treasureCoverImg: string | null;
  } | null;
}

export interface CreateFlashSaleSessionPayload {
  title: string;
  startTime: string;
  endTime: string;
  status?: number;
}

export type UpdateFlashSaleSessionPayload =
  Partial<CreateFlashSaleSessionPayload>;

export interface BindFlashSaleProductPayload {
  treasureId: string;
  flashPrice: string;
  flashStock?: number;
  sortOrder?: number;
}

export interface UpdateFlashSaleProductPayload {
  flashPrice?: string;
  flashStock?: number;
  sortOrder?: number;
}

// ─── System Config ────────────────────────────────────────────────────────────

export interface SystemConfigItem {
  key: string;
  value: string;
}

// ─── User Login Log ───────────────────────────────────────────────────────────

export interface UserLoginLog {
  id: string;
  userId: string;
  userNickname: string | null;
  userAvatar: string | null;
  loginTime: number;
  loginType: number; // 1=password 2=sms 3=third-party
  loginMethod: string | null; // password/google/facebook
  loginIp: string | null;
  loginDevice: string | null;
  countryCode: string | null;
  city: string | null;
  loginStatus: number; // 1=success 0=fail
  failReason: string | null;
  tokenIssued: number;
}

export interface QueryLoginLogParams {
  page?: number;
  pageSize?: number;
  userId?: string;
  loginIp?: string;
  loginMethod?: string;
  loginStatus?: number;
  startDate?: string;
  endDate?: string;
}

// ─── Admin Register Application ───────────────────────────────────────────────

export type ApplicationStatus = 'pending' | 'approved' | 'rejected';

export interface AdminApplication {
  id: string;
  username: string;
  realName: string;
  email: string;
  applyReason?: string;
  applyIp?: string;
  status: ApplicationStatus;
  reviewedBy?: string;
  reviewNote?: string;
  reviewedAt?: number | null;
  createdAt: number;
}

export interface CreateApplicationPayload {
  username: string;
  password: string;
  realName: string;
  email: string;
  applyReason?: string;
  recaptchaToken: string;
}

export interface ApplicationListParams {
  page?: number;
  pageSize?: number;
  status?: ApplicationStatus | 'all';
  username?: string;
}

// ─── Lucky Draw ───────────────────────────────────────────────────────────────

/** 奖品类型：1=优惠券 2=金币 3=余额 4=谢谢参与 */
export type LuckyDrawPrizeType = 1 | 2 | 3 | 4;

export interface LuckyDrawPrize {
  id: string;
  activityId: string;
  prizeType: LuckyDrawPrizeType;
  prizeName: string;
  couponId: string | null;
  couponName: string | null;
  prizeValue: number | null;
  probability: number;
  stock: number;
  sortOrder: number;
}

export interface LuckyDrawActivity {
  id: string;
  createdAt: number;
  title: string;
  description: string | null;
  treasureId: string | null;
  treasureName: string | null;
  /** 0=禁用 1=启用 */
  status: number;
  startAt: number | null;
  endAt: number | null;
  prizes?: LuckyDrawPrize[];
  prizesCount?: number;
  ticketsCount?: number;
}

export interface LuckyDrawResult {
  id: string;
  createdAt: number;
  userId: string;
  userNickname: string | null;
  userAvatar: string | null;
  prizeId: string;
  prizeName: string;
  prizeType: LuckyDrawPrizeType;
  activityId: string;
  activityTitle: string | null;
  orderId: string;
  couponName?: string | null;
  treasureName?: string | null;
  prizeSnapshot: unknown;
}

export interface CreateLuckyDrawActivityPayload {
  title: string;
  description?: string;
  treasureId?: string;
  status?: number;
  startAt?: string;
  endAt?: string;
}

export interface UpdateLuckyDrawActivityPayload {
  title?: string;
  description?: string;
  treasureId?: string;
  status?: number;
  startAt?: string;
  endAt?: string;
}

export interface CreateLuckyDrawPrizePayload {
  activityId: string;
  prizeType: LuckyDrawPrizeType;
  prizeName: string;
  couponId?: string;
  prizeValue?: number;
  probability: number;
  stock?: number;
  sortOrder?: number;
}

export interface UpdateLuckyDrawPrizePayload {
  prizeType?: LuckyDrawPrizeType;
  prizeName?: string;
  couponId?: string;
  prizeValue?: number;
  probability?: number;
  stock?: number;
  sortOrder?: number;
}

export interface QueryLuckyDrawResultsParams {
  page?: number;
  pageSize?: number;
  activityId?: string;
  userId?: string;
}

// ==================== Knowledge Base (RAG) ====================

export interface KnowledgeDocument {
  id: string;
  title: string;
  domain: string;
  docId: string;
  keywords: string[];
  locale: string;
  contentType: string;
  priority: string;
  content: string;
  rawContent: string | null;
  fileUrl: string | null;
  auditResult: AuditResult | null;
  isActive: boolean;
  version: number;
  processStatus: string;
  /** 最近一次处理失败原因（截断 500 字符）；成功路径为空 */
  processError?: string | null;
  /** 最近一次处理失败时间 */
  processFailedAt?: string | null;
  /** 失败阶段：enqueue / embedding / activate */
  processFailedStage?: 'enqueue' | 'embedding' | 'activate' | null;
  /** 已失败尝试次数 */
  processAttempts?: number;
  /** 解析质量四项检查明细；null/缺失 = 未采集 */
  parseChecks?: ParseChecks | null;
  /** 当前对外服务的版本 */
  activeVersion?: number;
  qualityScore: number | null;
  qualityFlags: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 解析质量四项检查（与后端 QualityCheckResult.checks 同构） */
export interface ParseChecks {
  truncation?: { passed: boolean; detail?: string };
  retentionRate?: { passed: boolean; rate?: number; detail?: string };
  encoding?: { passed: boolean; detail?: string };
  emptyContent?: { passed: boolean; detail?: string };
}

// ==================== Dual-Source Diff Types ====================

export interface DiffRange {
  type: 'equal' | 'added' | 'removed';
  value: string;
  count?: number;
  severity?: 'critical' | 'minor' | 'ignore';
}

export interface NumberError {
  raw: string;
  parsed: string;
  index: number;
  severity: 'critical' | 'minor';
}

export interface DiffResponse {
  documentId: string;
  rawContent: string;
  content: string;
  contentMatch: boolean;
  diffRanges: DiffRange[];
  numberErrors: NumberError[];
  wer: number;
  /** 生成这次审核结果时的文档版本；与当前 version 不同即为过期 */
  documentVersion?: number;
  /** 审核结果生成时间（ISO） */
  auditedAt?: string;
}

// ==================== 版本快照（知识正文 / 意图例句） ====================

/** 列表项：不含正文，只给长度，避免一次拉几十版全文。 */
export interface KnowledgeDocumentVersionSummary {
  id: string;
  documentId: string;
  version: number;
  contentHash: string;
  title: string;
  domain: string;
  locale: string;
  keywords: string[];
  contentType: string;
  priority: string;
  /** upload / create / update / rollback */
  source: string;
  /** 回滚产生的版本记录来源版本 */
  restoredFromVersion: number | null;
  createdBy: string | null;
  createdAt: string;
  contentLength: number;
}

/** 单版本：含正文，用于查看与回滚前确认。 */
export interface KnowledgeDocumentVersion extends Omit<
  KnowledgeDocumentVersionSummary,
  'contentLength'
> {
  content: string;
}

/** 快照正文 vs 当前正文的差异。 */
export interface KnowledgeDocumentVersionDiff {
  documentId: string;
  fromVersion: number;
  toVersion: number;
  contentMatch: boolean;
  diffRanges: DiffRange[];
  numberErrors: NumberError[];
  wer: number;
}

/** 意图例句域配置快照（列表项）。 */
export interface IntentExampleVersionSummary {
  id: string;
  domain: string;
  version: number;
  configHash: string;
  /** replace / append / reindex / rollback / undo-candidate */
  mode: string;
  source: string | null;
  candidateId: string | null;
  actorId: string | null;
  createdAt: string;
  sentenceCount: number;
  sectionCount: number;
}

/** 意图例句域配置快照（单版本，sentences 为 JSON 字符串）。 */
export interface IntentExampleVersion extends Omit<
  IntentExampleVersionSummary,
  'sentenceCount' | 'sectionCount'
> {
  sentences: string;
}

export interface VersionListResponse<T> {
  list: T[];
  nextCursor: number | null;
}

export interface AuditResult {
  contentMatch: boolean;
  diffRanges: DiffRange[];
  numberErrors: NumberError[];
  wer: number;
  /** 审核当时的文档版本；缺失 = 旧数据，无法判断是否过期 */
  documentVersion?: number;
  /** 审核生成时间（ISO） */
  auditedAt?: string;
}

export interface DocumentChunk {
  id: string;
  documentId: string;
  chunkIndex: number;
  content: string;
  tokenCount: number;
  documentVersion: number;
  /** 所属章节；旧版切分（无章节索引）时为 null */
  sectionId?: string | null;
  sectionIndex?: number | null;
  headingPath?: string | null;
  charStart?: number | null;
  charEnd?: number | null;
  createdAt: string;
  updatedAt: string;
}

/** 章节 manifest 中的一项（只含结构信息，不含正文）。 */
export interface DocumentSectionSummary {
  sectionIndex: number;
  sectionKey: string;
  headingPath: string;
  headingLevel: number;
  title: string;
  tokenCount: number;
}

/** `GET /admin/rag/:id/sections` 的响应。 */
export interface DocumentSectionManifest {
  documentVersion: number | null;
  sections: DocumentSectionSummary[];
  /** 没有已激活版本时的说明 */
  reason?: string;
}

export interface DocumentChunkDiffEntry {
  chunkIndex: number;
  change: 'added' | 'removed' | 'modified' | 'unchanged';
  previous: DocumentChunk | null;
  current: DocumentChunk | null;
}

export interface DocumentChunkDiff {
  currentVersion: number | null;
  previousVersion: number | null;
  changes: DocumentChunkDiffEntry[];
  summary: {
    added: number;
    removed: number;
    modified: number;
    unchanged: number;
  };
}

export interface CreateKnowledgeDocPayload {
  title: string;
  domain: string;
  docId: string;
  keywords: string[];
  locale?: string;
  contentType?: string;
  priority?: string;
  content: string;
}

// ==================== KB Generation Candidates (M2b) ====================

export type KbCandidateKind =
  | 'INTENT_EXAMPLE'
  | 'KEYWORD'
  | 'GOLDEN_QUERY'
  | 'DOMAIN_DESCRIPTION';

export type KbCandidateStatus =
  | 'PENDING'
  | 'APPROVED'
  | 'APPLIED'
  | 'AUTO_APPLIED'
  | 'REJECTED'
  | 'SUPERSEDED'
  | 'FAILED'
  | 'ROLLED_BACK';

export interface KbGenerationCandidate {
  id: string;
  runId: string;
  documentId: string;
  documentVersion: number;
  kind: KbCandidateKind;
  status: KbCandidateStatus;
  targetDomain: string;
  locale: string;
  text: string;
  normalizedHash: string;
  payload: Record<string, unknown> | null;
  nearestScore: number | null;
  nearestRef: string | null;
  source: string;
  generatorModel: string | null;
  promptVersion: string | null;
  confidence: number | null;
  needsReview: boolean;
  autoApplied: boolean;
  previousValue: unknown | null;
  rollbackableUntil: string | null;
  appliedBy: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  rejectReason: string | null;
  appliedAt: string | null;
  appliedRef: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface KbGenerationCandidateDetail extends KbGenerationCandidate {
  document: {
    id: string;
    title: string;
    docId: string;
    domain: string;
    version: number;
  } | null;
}

export interface KbCandidateListResponse {
  items: KbGenerationCandidate[];
  total: number;
  page: number;
  pageSize: number;
  stats: {
    byStatus: Partial<Record<KbCandidateStatus, number>>;
    byKind: Partial<Record<KbCandidateKind, number>>;
    pendingTotal: number;
  };
}

export interface QueryKbCandidatesParams extends PaginationParams {
  kind?: KbCandidateKind;
  status?: KbCandidateStatus;
  targetDomain?: string;
  documentId?: string;
  search?: string;
  needsReview?: boolean;
}

export interface KbGenerationRun {
  id: string;
  documentId: string;
  documentVersion: number;
  targetDomain: string;
  status: 'QUEUED' | 'RUNNING' | 'DONE' | 'SKIPPED' | 'FAILED';
  generatorModel: string | null;
  promptVersion: string;
  candidateCount: number;
  filteredCount: number;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface KbBatchResult {
  applied: number;
  rejected: number;
  skipped: number;
  failed: { id: string; error: string }[];
}

export interface UpdateKnowledgeDocPayload {
  title?: string;
  domain?: string;
  docId?: string;
  keywords?: string[];
  locale?: string;
  contentType?: string;
  priority?: string;
  content?: string;
}

export interface QueryKnowledgeDocParams extends PaginationParams {
  domain?: string;
  search?: string;
  priority?: string;
  isActive?: boolean;
}

// ==================== AI Prompt Management ====================

export interface KnowledgePrompt {
  id: string;
  name: string;
  displayName: string;
  description: string | null;
  category: string;
  domain: string | null;
  tsFallback: boolean;
  activeVersion: number;
  status: string;
  createdAt: string;
  updatedAt: string;
  versions?: KnowledgePromptVersion[];
}

export interface KnowledgePromptVersion {
  id: string;
  version: number;
  config?: Record<string, unknown>;
  changeLog: string | null;
  metrics?: Record<string, unknown> | null;
  isActive: boolean;
  createdAt: string;
}

export interface CreatePromptPayload {
  name: string;
  displayName: string;
  description?: string;
  category: string;
  domain?: string;
  config?: Record<string, unknown>;
}

export interface UpdatePromptPayload {
  displayName?: string;
  description?: string;
  status?: string;
  tsFallback?: boolean;
}

export interface QueryPromptParams extends PaginationParams {
  category?: string;
  domain?: string;
  status?: string;
  search?: string;
}

export interface CreatePromptVersionPayload {
  config: Record<string, unknown>;
  changeLog?: string;
}

export interface PromptDiffResult {
  v1: { version: number; createdAt: string; changeLog: string | null };
  v2: { version: number; createdAt: string; changeLog: string | null };
  diff: Array<{
    field: string;
    type: 'added' | 'removed' | 'modified' | 'unchanged';
    oldValue?: unknown;
    newValue?: unknown;
  }>;
}

// ---- Prompt Template & Tool Types (for template pre-fill + tool selector) ----

export interface PromptTemplateMeta {
  domain: string;
  label: string;
  description: string;
}

export interface PromptTemplateResponse {
  domain: string;
  config: Record<string, unknown>;
}

export interface PromptToolOption {
  name: string;
  description: string;
}

export interface PromptToolsResponse {
  domain: string;
  tools: PromptToolOption[];
}

export interface PromptMetrics {
  prompt: KnowledgePrompt;
  versions: Array<{
    version: number;
    metrics: Record<string, unknown> | null;
    changeLog: string | null;
    isActive: boolean;
    createdAt: string;
  }>;
  evalStats: Array<{
    version: number;
    _count: { id: number };
    _avg: {
      toolFailCount: number | null;
      latencyMs: number | null;
      totalTokens: number | null;
    };
  }>;
}

// ── Intent Examples ──

export interface IntentExampleSection {
  section: string;
  sentences: string[];
}

export interface IntentExampleGroup {
  name: string;
  examples: string[];
  sections?: IntentExampleSection[];
  requiredTags?: string[];
  hasAdminOverride: boolean;
  updatedAt: string | null;
  isAdminCreated?: boolean;
}

export interface CreateIntentExamplesPayload {
  domain: string;
  sentences: string[];
}

export interface UpdateIntentExamplesPayload {
  sentences: string[];
  mode?: 'append' | 'replace';
}

export interface UpdateIntentExamplesResponse {
  domain: string;
  count: number;
}

export interface TestClassificationPayload {
  input: string;
}

export interface TestClassificationResponse {
  intent: string;
  labels: { label: string; score: number }[];
  method: 'embedding' | 'llm_fallback';
  rawTop5?: { domain: string; similarity: number }[];
}

// ==================== AI Operations (admin-ai-ops) ====================

export interface AiQueueStats {
  name: string;
  /** false/缺失=本轮没读到队列（Redis 不可用），计数不可信，应显示「未知」 */
  available?: boolean;
  waiting: number;
  active: number;
  completed: number;
  failed: number;
  delayed: number;
  paused: number;
  total: number;
  isPaused: boolean;
}

export interface AiFailedJob {
  messageId: string;
  conversationId?: string;
  attemptsMade: number;
  failedReason: string;
  failedAt: string | null;
}

export interface AiOutboxItem {
  id: string;
  messageId: string;
  conversationId: string;
  userId: string;
  status: 'PENDING' | 'SENDING' | 'SENT' | 'FAILED';
  attempts: number;
  lastError: string | null;
  nextAttemptAt: string;
  sentAt: string | null;
  createdAt: string;
}

export interface AiFlowDefinition {
  id: string;
  flowType: string;
  version: number;
  definitionHash: string;
  status: string;
  createdBy: string | null;
  createdAt: string;
}

export interface AiFlowDefinitionDetail extends AiFlowDefinition {
  payload: Record<string, unknown>;
}

export interface AiFlowBinding {
  id: string;
  conversationId: string;
  flowType: string;
  definitionVersionId: string;
  definitionHash: string;
  status: string;
  flowStep: string;
  threadId: string | null;
  checkpointId: string | null;
  updatedAt: string;
  definition?: { version: number; status: string; definitionHash: string };
}

export interface AiFlowAudit {
  id: string;
  conversationId: string;
  flowType: string;
  action: string;
  actorId: string | null;
  reason: string | null;
  fromVersionId: string | null;
  toVersionId: string | null;
  threadId: string | null;
  checkpointId: string | null;
  createdAt: string;
  /** 来源标识，由服务端追加 */
  source?: 'flow-binding';
}

export interface AiUsageSummary {
  range: { from: string; to: string; timezone: string };
  coverage: { scope: string; note: string };
  totals: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    requests: number;
    users: number;
  };
  pricing: {
    inputPer1M: number;
    outputPer1M: number;
    currency: string;
    configured: boolean;
    /** 价格来源：env=显式环境变量；default=按聊天模型默认/覆盖价目；null=未配置 */
    source: 'env' | 'default' | null;
    /** 默认价目命中的模型名；env 来源为 null */
    model: string | null;
  };
  cost: {
    inputCost: number;
    outputCost: number;
    totalCost: number;
    currency: string;
    configured: boolean;
  };
  quota: {
    dailyTokenLimit: number;
    sessionTokenLimit: number;
    dailyCostLimit: number;
  };
  daily: Array<{
    date: string;
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    requests: number;
    inputCost: number;
    outputCost: number;
    totalCost: number;
    currency: string;
    configured: boolean;
  }>;
}

export interface AiUsageUser {
  userId: string;
  nickname: string | null;
  phoneMasked: string | null;
  avatar: string | null;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  requests: number;
  /** 所选区间内单日最高 token，用于判断是否真的触发每日限额 */
  maxDailyTokens?: number;
  estimatedCost?: number;
  costCurrency?: string;
  overDailyLimit: boolean;
}

/** 单用户用量详情（服务端已脱敏手机号、成本按全局单价估算）。 */
export interface AiUsageUserDetail {
  user: {
    id: string;
    nickname?: string | null;
    phone?: string | null;
    avatar?: string | null;
  };
  totals: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    requests: number;
  };
  cost: {
    inputCost: number;
    outputCost: number;
    totalCost: number;
    currency: string;
    configured: boolean;
  };
  quota: { dailyTokenLimit: number };
  daily: Array<{
    date: string;
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    requests: number;
    overDailyLimit: boolean;
  }>;
}

export interface AiMemoryRow {
  id: string;
  userId: string;
  kind: string;
  key: string;
  value: string;
  confidence: number;
  /** 0–1，合并排序用重要度。 */
  importance: number;
  sourceConversationId: string | null;
  sourceMessageId: string | null;
  version: number;
  status: string;
  expiresAt: string;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 单条记忆的合并历史（ADD / UPDATE / DELETE / NO-OP）。 */
export interface AiMemoryEventRow {
  id: string;
  userId: string;
  kind: string;
  key: string;
  action: string;
  oldValue: string | null;
  newValue: string | null;
  confidence: number | null;
  sourceConversationId: string | null;
  sourceMessageId: string | null;
  /** system | admin */
  actor: string;
  /** correction=用户改口触发的 UPDATE/DELETE；null=未标注或历史事件 */
  reason: string | null;
  createdAt: string;
}

/** 近 N 天记忆质量聚合（不包含任何记忆值）。 */
export interface AiMemoryStats {
  range: { from: string; to: string; days: number | null };
  total: number;
  byAction: { ADD: number; UPDATE: number; DELETE: number; 'NO-OP': number };
  /** reason='correction' 且动作是 UPDATE/DELETE。 */
  corrections: number;
  topKeys: Array<{ key: string; count: number }>;
  /** 仅 groupBy=day 时返回；只含有事件的日期，不补零。 */
  daily?: Array<{ date: string; count: number }>;
}

export interface AiMemorySummaryRow {
  id: string;
  userId: string;
  threadId: string | null;
  conversationId: string | null;
  summary: string;
  /** 权威覆盖游标：已覆盖到第几条会话消息。 */
  coveredMessageCount: number;
  coveredToSeqId: number;
  tokenCount: number;
  /** ACTIVE / FAILED / CLEARED。 */
  status: string;
  /** 最近一次失败原因分类。 */
  lastErrorCode: string | null;
  /** 最新消息游标 − 已覆盖游标；无会话时为 null。 */
  coverageLag: number | null;
  expiresAt: string;
  updatedAt: string;
}

// ==================== AI Quality / Security / Support / Insights ====================

export type EvalDatasetStatus = 'active' | 'frozen' | 'archived';
export type EvalDatasetCategory =
  | 'canonical'
  | 'frozen'
  | 'archived'
  | 'system'
  | 'active';

export interface EvalDatasetMetadata {
  purpose?: string;
  status?: EvalDatasetStatus;
  owner?: string;
  frozen?: boolean;
  system?: boolean;
  canonicalFor?: string;
  [key: string]: unknown;
}

export interface EvalDatasetGovernance {
  purpose: string | null;
  status: EvalDatasetStatus;
  owner: string | null;
  frozen: boolean;
  system: boolean;
  canonicalFor: string | null;
  category: EvalDatasetCategory;
}

/** 轻量递归 schema 节点：兼容旧 { fields } 与新 { type:'object', properties }。 */
export interface EvalSchemaNode {
  type: 'string' | 'number' | 'boolean' | 'string[]' | 'object' | 'array';
  /** 节点级必填；原始递归 schema 输入也允许对象级 required 字段名数组。 */
  required?: boolean | string[];
  maxLength?: number;
  enum?: string[];
  minItems?: number;
  maxItems?: number;
  properties?: Record<string, EvalSchemaNode>;
  additionalProperties?: boolean;
  items?: EvalSchemaNode;
  title?: string;
  description?: string;
  placeholder?: string;
  example?: unknown;
}

export interface EvalObjectSchema {
  type?: 'object';
  fields?: Record<string, EvalSchemaNode>;
  properties?: Record<string, EvalSchemaNode>;
  required?: string[];
  additionalProperties?: boolean;
  [key: string]: unknown;
}

export interface EvalDataset {
  id: string;
  name: string;
  description: string | null;
  inputSchema?: EvalObjectSchema | null;
  expectedOutputSchema?: EvalObjectSchema | null;
  metadata?: EvalDatasetMetadata | null;
  governance?: EvalDatasetGovernance;
  activeVersionId?: string | null;
  activeVersion?: {
    id: string;
    version: number;
    contentHash?: string;
  } | null;
  hasUnpublishedChanges?: boolean;
  unpublishedCount?: number;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  _count?: { cases: number; runs: number };
  /** 数据集详情分页：cases 只承载当前页，总数看这里 */
  casesTotal?: number;
  page?: number;
  pageSize?: number;
}

export interface EvalCase {
  id: string;
  datasetId: string;
  externalKey?: string | null;
  question: string;
  answer: string;
  expect: Record<string, any>;
  expected?: string | Record<string, any> | null;
  /** 预期答案一等字段（correctness 判官的参考） */
  expectedAnswer?: string | null;
  /** 结构化必答事实（CASE_REQUIRED_FACTS_V1）；判分范围只取 factId */
  requiredFacts?: unknown;
  metadata?: Record<string, any> | null;
  sourceFeedbackId?: string | null;
  source?: string | null;
  tags: string[] | null;
  /** 行级版本号：编辑产生新版本，冲突时回传 expectedCaseVersion */
  version?: number;
  isDeleted?: boolean;
  deletedAt?: string | null;
  createdAt: string;
  updatedAt?: string;
}

/** 创建/导入/预校验共用的归一化用例输入。 */
export interface EvalCaseInput {
  externalKey?: string;
  question: string;
  answer?: string;
  expect?: Record<string, any>;
  expected?: string | Record<string, any>;
  expectedAnswer?: string;
  requiredFacts?: unknown;
  metadata?: Record<string, any>;
  sourceFeedbackId?: string;
  source?: string;
  tags?: string[];
}

export interface EvalImportResult {
  datasetId: string;
  total: number;
  created: number;
  updated: number;
  skipped: Array<{ externalKey: string; reason: string }>;
  failed: Array<{
    index: number;
    externalKey: string | null;
    reason: string;
    issues?: Array<{ path: string; code: string; message: string }>;
  }>;
}

export interface EvalPrecheckError {
  row: number;
  externalKey: string | null;
  path: string;
  code: string;
  message: string;
}

export interface EvalPrecheckWarning {
  row: number;
  code: string;
  severity: 'warning' | 'blocking';
  message: string;
  externalKey?: string | null;
  datasetId?: string;
  datasetName?: string;
}

export interface EvalPrecheckResponse {
  datasetId: string;
  sourceFormat: string | null;
  total: number;
  validCount: number;
  errors: EvalPrecheckError[];
  warnings: EvalPrecheckWarning[];
  summary: { willCreate: number; willUpdate: number; willSkip: number };
}

export interface EvalDraftDiffCase {
  caseId: string;
  externalKey: string | null;
  question: string;
  changedFields?: string[];
  fromVersion?: number;
  toVersion?: number;
}

export interface EvalDatasetDraftDiff {
  datasetId: string;
  activeVersionId: string | null;
  hasUnpublishedChanges: boolean;
  unpublishedCount: number;
  added: EvalDraftDiffCase[];
  modified: EvalDraftDiffCase[];
  removed: EvalDraftDiffCase[];
  unchanged: number;
  summary: {
    added: number;
    modified: number;
    removed: number;
    unchanged: number;
  };
}

export interface EvalVersionChangeSummary {
  baseVersion: number | null;
  isFirstVersion: boolean;
  total: number;
  added: number;
  modified: number;
  removed: number;
  unchanged: number;
}

export interface EvalDatasetVersionRunMetrics {
  rateKind: 'accuracy' | 'passRate';
  rate: number | null;
  judgedCases?: number | null;
  coverage?: number | null;
  correct?: number | null;
  incorrect?: number | null;
  judgeError?: number | null;
  judgeAgreement?: number | null;
  judgeAgreementMeasured?: number | null;
  validPassRate?: number | null;
  judged?: number | null;
  total?: number | null;
  judgeErrorRate?: number | null;
  executionErrorRate?: number | null;
}

export interface EvalDatasetVersionLatestRun {
  id: string;
  mode: string;
  scope: string | null;
  isBaseline: boolean;
  metricFamily: string;
  judgeModel: string | null;
  judgeVendor: string | null;
  judgeSpecVersion: string | null;
  judgePromptHash: string | null;
  metricSpecVersion: string | null;
  codeVersion: string | null;
  variableMappingVersionId: string | null;
  knowledgeFingerprint: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  metrics: EvalDatasetVersionRunMetrics;
}

export interface EvalDatasetVersion {
  id: string;
  datasetId: string;
  version: number;
  contentHash: string;
  cases: Array<{ caseId: string; caseVersion: number }>;
  createdBy: string | null;
  createdAt: string;
  reason?: string | null;
  /** 版本历史聚合字段：发布原因（持久化优先，历史版本回查审计） */
  publishReason?: string | null;
  createdByName?: string | null;
  changeSummary?: EvalVersionChangeSummary;
  latestRun?: EvalDatasetVersionLatestRun | null;
}

export interface EvalDatasetVersionChanges {
  versionId: string;
  version: number;
  baseVersion: number | null;
  isFirstVersion: boolean;
  summary: {
    total: number;
    added: number;
    modified: number;
    removed: number;
    unchanged: number;
  };
  added: EvalDraftDiffCase[];
  modified: EvalDraftDiffCase[];
  removed: EvalDraftDiffCase[];
  unchanged: number;
}

export interface EvalDatasetPublishResult {
  version: EvalDatasetVersion;
  created: boolean;
}

/** 用例不可变历史行（AiEvalCaseVersion）。 */
export interface EvalCaseVersion {
  id: string;
  caseId: string;
  version: number;
  question: string;
  answer: string;
  expect: Record<string, any>;
  tags: string[] | null;
  expected: string | Record<string, any> | null;
  expectedAnswer: string | null;
  requiredFacts?: unknown;
  metadata: Record<string, any> | null;
  validFrom: string;
  validTo: string | null;
  createdBy: string | null;
  createdAt: string;
}

export interface EvalCaseVersionsResponse {
  caseId: string;
  /** 当前行版本，UI 用它标「当前」 */
  currentVersion: number;
  isDeleted: boolean;
  versions: EvalCaseVersion[];
  total: number;
  page: number;
  pageSize: number;
}

export interface EvalEvaluatorVersion {
  id: string;
  evaluatorId: string;
  version: number;
  promptTemplate: string;
  promptHash: string;
  model: string;
  vendor: string;
  modelParams: Record<string, any> | null;
  outputDefinition: Record<string, any> | null;
  variableMapping: Record<string, any> | null;
  isDeleted: boolean;
  deletedAt: string | null;
  createdBy: string | null;
  createdAt: string;
}

export interface EvalEvaluator {
  id: string;
  key: string;
  name: string;
  description: string | null;
  /** BUILTIN | CUSTOM */
  source: string;
  activeVersionId: string | null;
  activeVersion?: EvalEvaluatorVersion | null;
  /** 全部历史版本（含软删，按版本倒序） */
  versions?: EvalEvaluatorVersion[];
  createdAt: string;
  updatedAt: string;
}

export interface EvalRuleAssignment {
  id: string;
  ruleId: string;
  evaluatorVersionId: string;
  enabledAt: string;
  disabledAt: string | null;
  /** disabledAt === null */
  active: boolean;
  evaluatorVersion?: EvalEvaluatorVersion & {
    evaluator?: { key: string; name: string } | null;
  };
}

export interface EvalRule {
  id: string;
  ruleKey: string;
  version: number;
  name: string;
  /** EXTERNAL_RUN | INTERNAL_RUN | DATASET_ITEM */
  targetObject: string;
  filter: Record<string, any> | null;
  sampling: number;
  delayMs: number;
  isDeleted: boolean;
  deletedAt: string | null;
  createdBy: string | null;
  createdAt: string;
  /** 同 ruleKey 下未删除的最大 version */
  isCurrent?: boolean;
  assignments?: EvalRuleAssignment[];
}

/** 运行钉住的配置快照；历史运行缺字段时为 null。 */
export interface EvalRunPinnedVersions {
  /** 任务判官（内部运行 / 外部提交）的 spec 版本与模型，随 run 行留存 */
  taskJudge?: {
    specVersion: string;
    model: string | null;
    vendor: string | null;
  } | null;
  datasetVersion: {
    id: string;
    version: number;
    contentHash: string;
    datasetId: string;
    datasetName: string | null;
  } | null;
  variableMappingVersion: {
    id: string;
    version: number;
    mappingHash: string;
    key: string | null;
    name: string | null;
  } | null;
  evaluators: Array<{
    evaluatorVersionId: string;
    evaluatorKey: string | null;
    evaluatorName: string | null;
    version: number | null;
    model: string | null;
    vendor: string | null;
    scoreType: string | null;
  }>;
}

/** 知识库回归状态：当前语料 vs 上次全量运行快照（服务端实时计算） */
export interface KbRegressionStatus {
  currentFingerprint: string;
  generatedAt: string;
  covered: boolean;
  needsFullRun: boolean;
  baseline: {
    runId: string;
    fingerprint: string;
    finishedAt: string | null;
  } | null;
  changedDocs: Array<{
    docId: string;
    locale: string;
    change: 'added' | 'removed' | 'content_changed';
    previous: {
      activeVersion: number;
      activeChunkHash: string | null;
      activeChunkCount: number;
    } | null;
    current: {
      activeVersion: number;
      activeChunkHash: string | null;
      activeChunkCount: number;
    } | null;
  }>;
  affectedCaseIds: string[];
  affectedCaseCount: number;
  /** 变更文档里没有任何用例覆盖的 docId：这些改动不会被回归证明 */
  uncoveredDocIds: string[];
  pendingActivation: Array<{
    docId: string;
    locale?: string;
    reasons?: string[];
    [key: string]: unknown;
  }>;
  lastSubsetRun: {
    id: string;
    finishedAt: string | null;
    fingerprint: string | null;
    stable: boolean | null;
    summary: Record<string, any> | null;
  } | null;
}

/** 一次管理端触发的子集回归记录（服务端状态机）。 */
export interface KbRegressionTriggerView {
  id: string;
  status: 'PENDING' | 'DISPATCHED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED';
  scope: string;
  docIds: string[];
  baseRunId: string;
  kinds: string[];
  targetApiBaseUrl: string;
  requestedBy: string;
  githubRunId: string | null;
  githubRunUrl: string | null;
  error: string | null;
  createdAt: string;
  dispatchedAt: string | null;
  finishedAt: string | null;
}

export interface KbRegressionTriggerSummary {
  enabled: boolean;
  targetApiBaseUrl: string | null;
  active: KbRegressionTriggerView | null;
  recent: KbRegressionTriggerView[];
}

export interface KbRegressionTriggerResult {
  id: string;
  status: KbRegressionTriggerView['status'];
  targetApiBaseUrl: string;
  githubRunId: string | null;
  githubRunUrl: string | null;
  createdAt: string;
}

export interface RunEvidenceCheck {
  id: string;
  ok: boolean;
  message: string;
}

export interface RunEvidence {
  runId: string;
  ok: boolean;
  codeVersion: string | null;
  knowledgeFingerprint: string | null;
  checks: RunEvidenceCheck[];
  /** 应用侧发布开关（advisory | enforce），与 AiEvalRun.gateMode 无关 */
  releaseGateMode?: ReleaseGateMode;
}

/** 应用侧发布门禁模式；`deploy` 是 CI 侧仓库变量/输入，不是本接口的值。 */
export type ReleaseGateMode = 'advisory' | 'enforce';

export interface ReleaseGateModeResponse {
  mode: ReleaseGateMode;
  /** db=库里显式配置，default=缺失/非法/读取失败回落 */
  source: 'db' | 'default';
  raw: string | null;
}

/** 单用例一次运行的判定归一：未判定（判官无结论）不算失败。 */
export type EvalCaseOutcome = 'pass' | 'fail' | 'undecided';

export interface EvalCaseHistoryPoint {
  runId: string;
  status: string;
  mode: string | null;
  scope: string | null;
  isBaseline: boolean | null;
  startedAt: string;
  verdict: string | null;
  answerVerdict: string | null;
  judgeErrorKind: string | null;
  score: number | null;
  answerScore: number | null;
  outcome: EvalCaseOutcome;
}

export interface EvalCaseHistory {
  caseId: string;
  datasetId: string;
  case: {
    id: string;
    question: string;
    tags: string[] | null;
    sourceFeedbackId: string | null;
  };
  timeline: EvalCaseHistoryPoint[];
}

/** 两次运行的描述性差异分类；显著性由 compare.py 负责，页面不得声称。 */
export type EvalDiffClass =
  | 'newFailure'
  | 'fixed'
  | 'regressed'
  | 'stillFailing';

export interface EvalDiffItem {
  caseId: string;
  question: string;
  baselineVerdict: string | null;
  currentVerdict: string | null;
}

/** 差异接口回传的运行元数据快照；缺失字段为 null，不是空字符串。 */
export interface EvalRunDiffMeta {
  id: string;
  mode: string | null;
  status: string | null;
  scope: string | null;
  metricFamily: string;
  metricSpecVersion: string | null;
  judgeSpecVersion: string | null;
  datasetHash: string | null;
  startedAt: string | null;
}

/**
 * 跨运行抖动：只在两次都拿到布尔结论的用例上统计。
 * `flipRate` 为 0..1 小数；样本为 0 时为 null，页面显示「未记录」而非 0。
 */
export interface EvalRunDrift {
  sample: number;
  flips: number;
  flipRate: number | null;
  direction: { improved: number; worsened: number };
  rawVerdictChanges: Array<{
    caseId: string;
    baselineVerdict: string | null;
    currentVerdict: string | null;
  }>;
  lowSample: boolean;
  sameInput: boolean;
  judgeNondeterminismLikely: boolean;
}

export interface EvalRunDiff {
  runId: string;
  baselineRunId: string;
  metricFamily: string;
  /** 旧后端没有该字段；新后端总是带两端元数据。 */
  runs?: { current: EvalRunDiffMeta; baseline: EvalRunDiffMeta };
  /** 旧后端缺少该字段时按可比处理（当时没有不可比判定）。 */
  comparable?: boolean;
  incomparableReasons?: string[];
  /** 溯源字段缺失只提示，不阻断比较。 */
  warnings?: string[];
  comparability: {
    compared: number;
    undecided: number;
    missingBaseline: number;
  };
  /** 旧后端或不可比时为 null。 */
  drift?: EvalRunDrift | null;
  /** 不可比时两者都是 null——页面不得渲染差异数字。 */
  counts: Record<EvalDiffClass, number> | null;
  classes: Record<EvalDiffClass, EvalDiffItem[]> | null;
  note: string;
}

export interface RunCalibrationDisagreement {
  /** 运行口径为 caseId；会话集口径为 conversationId。 */
  caseId: string;
  conversationId?: string | null;
  question: string | null;
  judgeVerdict: string;
  humanCorrectness: string;
  judgeReason: string | null;
  humanComment: string;
  labelerId: string;
}

interface CalibrationBase {
  /** 校准口径：按一次运行，或按会话集。 */
  scope: 'run' | 'conversation_set';
  threshold: number;
  /** 可比对的人工标注数（判官有结论） */
  n: number;
  /** 未纳入比对：预标注、标签为空等人工侧不可用项 */
  excluded: number;
  /** 有标注但判官没有结论：判官失败、结果缺失、非首轮等 */
  unavailable: number;
  /** 二元通过率：人工 solved、内部判官 solved、外部判官 correct；样本不足时 null */
  humanPassRate: number | null;
  judgePassRate: number | null;
  disagreements: RunCalibrationDisagreement[];
  note: string;
}

/**
 * 判官校准结果。样本不足时没有 agreementRate 字段——
 * 页面不能把「样本不足」渲染成 0% 或任何百分比。
 */
export type RunCalibration = CalibrationBase & {
  scope: 'run';
  runId: string;
  datasetId: string;
  metricFamily: string;
} & (
    | {
        status: 'ok';
        agreements: number;
        agreementRate: number;
      }
    | { status: 'insufficientSample' }
  );

/**
 * 会话集口径的一个指标族分组。内部解决度与外部答案正确性维度不同，
 * 必须各自过门槛、各自算一致率，页面不得合成跨族百分比。
 */
export type ConversationCalibrationGroup = {
  metricFamily: string;
  /** 该族里有配对结论的会话数 */
  conversations: number;
  status: 'ok' | 'insufficientSample';
  n: number;
  excluded: number;
  unavailable: number;
  humanPassRate: number | null;
  judgePassRate: number | null;
  agreements?: number;
  agreementRate?: number;
  disagreements: RunCalibrationDisagreement[];
  note: string;
};

/** 会话集口径校准：只采用有运行/用例关联的会话标注，按指标族分组。 */
export type ConversationCalibration = {
  scope: 'conversation_set';
  threshold: number;
  groups: ConversationCalibrationGroup[];
  /** 有标注但无法定位运行/结果的条数（无关联、结果缺失）。 */
  unlinked: number;
  /** 人工侧不可校准的条数（非人工、预标注、标签为空）。 */
  excluded: number;
  note: string;
};

export interface EvalRun {
  id: string;
  datasetId: string;
  status: string;
  /** EXTERNAL：结果由 tools/eval/e2e harness 写入，不属于管理端复跑 */
  mode?: 'STORED' | 'LIVE' | 'EXTERNAL';
  /** 运行范围：full 全量 / subset 受影响子集（子集不得登记基线） */
  scope?: 'full' | 'subset' | string | null;
  baselineRunId?: string | null;
  createdBy: string | null;
  datasetSnapshot?: Record<string, any> | null;
  codeVersion?: string | null;
  gateMode?: string | null;
  judgeSpecVersion?: string | null;
  metricSpecVersion?: string | null;
  /** 内部运行的指标族（verdict3）；EXTERNAL 为 answer_accuracy-v3（见 summary） */
  metricFamily?: string | null;
  /** 内部运行的单条判官采样次数（当前固定 1，不能冒充多次采样的基线） */
  judgeSampleCount?: number | null;
  /** run 级执行失败类别（如 live_call）；与 unsolved / judge_error 分账 */
  executionErrorKind?: string | null;
  isBaseline?: boolean;
  summary: Record<string, any> | null;
  startedAt: string;
  finishedAt: string | null;
  /** 运行钉住的数据集/映射/判官版本与模型；历史运行可能为 null */
  pinnedVersions?: EvalRunPinnedVersions | null;
  /** 运行结果分页：results 只承载当前页 */
  resultsTotal?: number;
  page?: number;
  pageSize?: number;
  results?: Array<{
    id: string;
    /** 任务成功率；EXTERNAL run 为 null */
    verdict: string | null;
    /** 任务成功率分数；EXTERNAL run 为 null */
    score: number | null;
    /** 答案准确性（correct/complete | incomplete | incorrect | reference_gap | judge_error） */
    answerVerdict?:
      | 'correct'
      | 'complete'
      | 'incomplete'
      | 'incorrect'
      | 'reference_gap'
      | 'judge_error'
      | null;
    answerScore?: number | null;
    grounding?: string | null;
    judgeErrorKind?: string | null;
    judgeInputHash?: string | null;
    judgeSpecVersion?: string | null;
    reason: string;
    actualAnswer?: string | null;
    judgeModel?: string | null;
    judgeVendor?: string | null;
    vendorIndependent?: boolean | null;
    latencyMs: number | null;
    /** 本轮检索证据（LIVE 运行才有）；历史行与 STORED 为 null */
    retrievalEvidence?: {
      attempted: boolean;
      skipReason: string | null;
      timedOut: boolean;
      hitCount: number;
      chunks: Array<{
        chunkId: string;
        documentId: string;
        title: string;
        domain: string;
        score: number;
      }>;
    } | null;
    case: EvalCase;
  }>;
}

export interface AiTraceRow {
  id: string;
  conversationId: string;
  triggerMessageId: string | null;
  aiMessageId: string | null;
  userId: string | null;
  source: string;
  intent: string | null;
  input: string | null;
  output: string | null;
  status: string;
  latencyMs: number | null;
  promptTokens: number | null;
  completionTokens: number | null;
  promptName: string | null;
  promptVersion: number | null;
  metadata: Record<string, any> | null;
  /** trace 与会话无外键；会话已删除时该 trace 仍保留，但无法跳转上下文。 */
  hasConversation?: boolean;
  createdAt: string;
}

export interface AiSpanRow {
  id: string;
  traceId: string;
  type: string;
  name: string;
  status: string;
  input: Record<string, any> | null;
  output: Record<string, any> | null;
  error: string | null;
  startedAt: string;
  endedAt: string | null;
  durationMs: number | null;
  metadata: Record<string, any> | null;
}

export interface AiScoreRow {
  id: string;
  traceId: string | null;
  conversationId: string | null;
  messageId: string | null;
  source: string;
  /** 量纲：binary=0/1 判定，graded=0..1 连续分；展示分数前先看这里 */
  valueKind: 'binary' | 'graded';
  value: number | null;
  stringValue: string | null;
  comment: string | null;
  adminId: string | null;
  metadata: Record<string, any> | null;
  createdAt: string;
}

export interface AiTraceDetail extends AiTraceRow {
  spans: AiSpanRow[];
  scores?: AiScoreRow[];
}

export interface AiSecurityEventRow {
  id: string;
  type: string;
  mode: string;
  length: number;
  userIdHash: string | null;
  conversationId: string | null;
  status?: string;
  note?: string | null;
  reviewedBy?: string | null;
  reviewedAt?: string | null;
  createdAt: string;
}

export interface AiSecuritySummary {
  total: number;
  byType: Array<{ type: string; count: number }>;
  byMode: Array<{ mode: string; count: number }>;
  byStatus?: Array<{ status: string; count: number }>;
  latestAt: string | null;
  /** detector 的生效档位（off/log/enforce） */
  mode: string;
  /** 配置原值；与 mode 不同时说明拼错/不可识别 */
  configuredMode?: string | null;
  modeMismatch?: boolean;
  /** 生效值来自哪里：配置中心覆盖 / 环境变量 / 默认 */
  modeSource?: 'db' | 'env' | 'default';
  /** 配置缓存刷新失败，当前展示的是最后已知值 */
  modeStale?: boolean;
}

export interface SupportSlaSnapshotRow {
  id: string;
  waiting: number;
  breached: number;
  longestWait: number;
  createdAt: string;
}

export interface AiInsightsRate {
  numerator: number;
  denominator: number;
  /** 0~1 小数；分母为 0 时为 0 */
  rate: number;
}

export interface AiInsightsOverview {
  range: { from: string; to: string; timezone: string };
  conversations: number;
  messages: { ai: number; user: number; human: number };
  feedback: {
    repeatedQuestion: number;
    abandoned: number;
    transferred: number;
    /** 信号区“疑似误转”，与 transferred 同值；不等于已确认误转 */
    suspectedMisTransfer?: number;
    byReviewStatus: Array<{ status: string; count: number }>;
  };
  transfers: {
    total: number;
    byReason: Array<{ reason: string; count: number }>;
    rate: number;
    numerator?: number;
    denominator?: number;
  };
  rates?: {
    modelError: AiInsightsRate;
    serviceError: AiInsightsRate;
    misTransfer: AiInsightsRate;
  };
  usage: { totalTokens: number; requests: number };
  notes: string[];
}

export interface ConversationDiagnosisFlag {
  key: string;
  label: string;
  detail: string;
  severity: 'high' | 'medium' | 'low';
}

export interface ConversationDiagnosis {
  unanswered: boolean;
  lastUserMessageAt: string | null;
  idleMinutes: number | null;
  sensitiveRequest: boolean;
  languageMismatch: boolean;
  intentFlowMismatch: boolean;
  hasTrace: boolean;
  flags: ConversationDiagnosisFlag[];
}

export interface ConversationDebugSnapshot {
  conversationId: string;
  threadId: string | null;
  checkpointId: string | null;
  userId?: string | null;
  flowState: Record<string, any>;
  contextState: Record<string, any>;
  /** 每个槽位键的只读来源分类；旧快照缺该字段时全部归「其他」。 */
  slotSources?: Record<string, 'user' | 'tool' | 'other'>;
  pendingConfirm: Record<string, any> | null;
  previousIntent: string;
  messages: Array<{
    id?: string;
    type: string;
    content: string;
    createdAt?: string | null;
    source?: string | null;
  }>;
  diagnosis?: ConversationDiagnosis;
  actions?: Array<{
    id: string;
    action: string;
    status: string;
    messageId?: string | null;
    createdAt: string | null;
    expiresAt?: string | null;
    error?: string | null;
  }>;
  checkpoints?: Array<{
    checkpointId: string;
    createdAt: string | null;
    previousIntent: string;
    flowType: string | null;
    step: string | null;
    messageCount: number;
  }>;
  error?: string;
}

export interface AiEvalReportSummary {
  file: string;
  runId: string;
  datasetVersion: string;
  generatedAt: string;
  mode: string | null;
  gatePassed: boolean | null;
  schema: 'legacy' | 'v1';
  judgeVersion: string | null;
  conversationCount: number;
  drillCount: number;
  aggregates: Record<
    string,
    { pass: number; fail: number; unknown: number; rate: number | null }
  >;
  gates: Array<{ key: string; label: string; ok: boolean; detail: string }>;
  fairness: Array<{
    dimension: string;
    key: string;
    spread: number | null;
    flagged: boolean;
    note: string;
  }>;
}

export type AiOpsMetricUnit = 'count' | 'ratio' | 'ms' | 'second';

export interface AiOpsSeriesPoint {
  date: string;
  value: number | null;
  numerator: number;
  denominator: number;
  sampleSize: number;
}

export interface AiOpsSeries {
  key: string;
  label: string;
  unit: AiOpsMetricUnit;
  dimension: 'ALL' | 'intent';
  points: AiOpsSeriesPoint[];
}

export interface AiOpsTrendResponse {
  days: number;
  timezone: 'UTC';
  generatedAt: string;
  daysWithData: number;
  series: AiOpsSeries[];
}

export interface AiEvalReportTrendPoint {
  runId: string;
  generatedAt: string;
  datasetVersion: string;
  mode: string | null;
  schema: 'legacy' | 'v1';
  gatePassed: boolean | null;
  conversationCount: number;
  aggregates: Record<
    string,
    { pass: number; fail: number; unknown: number; rate: number | null }
  >;
  comparable: boolean;
  incomparableReasons: string[];
}

/** 标注样本流量来源；未选择时由后端按环境取默认值。 */
export type AiAnnotationTraffic = 'all' | 'real' | 'sim' | 'acceptance';

export interface AiAnnotationLabels {
  correctness: 'solved' | 'partial' | 'unsolved' | 'unsafe' | 'abstain' | null;
  comment: string;
}

export interface AiAnnotationRow {
  caseId: string;
  turn: number;
  conversationId?: string;
  /** 运行作用域下该会话所属运行；生产窗口样本为 null。 */
  runId?: string | null;
  /** 运行作用域下该会话对应的用例；生产窗口样本为 null。 */
  evalCaseId?: string | null;
  /**
   * 该轮次在校准数据集中的样本锚点；null 表示尚未提升为校准样本。
   * 提升后才能补期望并参与样本级校准。
   */
  sample?: {
    caseId: string;
    externalKey: string;
    isDeleted: boolean;
    version: number;
    expect?: Record<string, unknown> | null;
  } | null;
  source?: string;
  language?: string;
  intent?: string;
  question: string;
  answer: string;
  status: 'pending' | 'done';
  labels: AiAnnotationLabels;
  labelerId: string;
  /** 当前展示的标签来自人工还是预标注；null 表示还没标注。 */
  labelSource: 'human' | 'prelabel' | null;
  confidence: number | null;
  guidelineVersion: string | null;
  /** 预标注建议单独保留，人工改判后仍可追溯。 */
  prelabel: {
    correctness: AiAnnotationLabels['correctness'];
    confidence: number | null;
    guidelineVersion: string;
  } | null;
  updatedAt: string | null;
}

/** 会话轮次提升为校准样本的结果；重复提升同期望返回 created=false。 */
export interface CalibrationSamplePromotion {
  created: boolean;
  datasetId: string;
  caseId: string;
  externalKey: string;
  sourceConversationId: string;
  sourceTurn: number;
  expect: Record<string, unknown>;
  version: number;
}

export type CategoryLabel = 'solved' | 'partial' | 'unsolved';

/**
 * 样本级三分类一致性。只有内部 verdict3 才有矩阵；外部指标族返回
 * notApplicable，分类样本不足时不得渲染任何百分比。
 */
export type CategoryAgreement =
  | {
      status: 'ok';
      labels: CategoryLabel[];
      /** 分类样本量，可能小于二元 n（unsafe / abstain 被排除）。 */
      n: number;
      agreements: number;
      agreementRate: number;
      /** pe=1 时无定义，后端返回 null。 */
      cohenKappa: number | null;
      weightedF1: number;
      /** 行 = 判官，列 = 人工；固定 9 项。 */
      matrix: Array<{
        judge: CategoryLabel;
        human: CategoryLabel;
        count: number;
      }>;
      excludedLabels: { unsafe: number; abstain: number };
      note: string;
    }
  | {
      status: 'insufficientSample';
      n: number;
      excludedLabels: { unsafe: number; abstain: number };
      note: string;
    }
  | { status: 'notApplicable'; note: string };

/**
 * 样本级校准结果。n<20 时后端结构上不给 agreements / agreementRate，
 * 页面只能显示「样本不足」，不得渲染成 0%。
 */
type SampleCalibrationBase = {
  scope: 'sample';
  threshold: number;
  datasetId: string | null;
  runId: string | null;
  datasetVersionId: string | null;
  judgeSpecVersion: string | null;
  judgePromptHash: string | null;
  judgeModel: string | null;
  metricFamily: string | null;
  categoryAgreement?: CategoryAgreement;
  n: number;
  excluded: number;
  unavailable: number;
  /** 有会话标注但未提升为校准样本的条数。 */
  unlinked: number;
  /** 已提升但本次运行没有判分结果的条数。 */
  unmatched: number;
  humanPassRate: number | null;
  judgePassRate: number | null;
  disagreements: RunCalibrationDisagreement[];
  note: string;
};

export type SampleCalibration = SampleCalibrationBase &
  (
    | {
        status: 'ok';
        agreements: number;
        agreementRate: number;
      }
    | { status: 'noDataset' | 'noRun' | 'insufficientSample' }
  );
