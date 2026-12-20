/**
 * API 接口定义示例
 * 使用方法：根据后端接口定义具体的 API 方法
 */

import http from './http';
import type {
  PaginatedResponse,
  PaginationParams,
  RequestConfig,
} from './types';
import {
  Product,
  Category,
  User,
  TreasureGroup,
  LoginResponse,
  AdminUser,
  AdminCreateUser,
  AdminUpdateUser,
  CreateProduct,
  actSectionWithProducts,
  actSectionBindProducts,
  createActSectionPayload,
  Banner,
  BannerListParams,
  CreateBannerPayload,
  OrderListParams,
  Order,
  Coupon,
  CreateCouponPayload,
  CouponListParams,
  TransactionsListParams,
  WalletTransaction,
  WithdrawListParams,
  ManualAdjustPayload,
  AuditWithdrawPayload,
  WithdrawOrder,
  RechargeOrder,
  RechargeListParams,
  FinanceStatistics,
  QueryListAddressParams,
  AddressResponse,
  UpdateAddress,
  Province,
  City,
  Barangay,
  KycRecordListParams,
  AuditKycParams,
  ProductListParams,
  QueryClientUserParams,
  ClientUserListItem,
  ClientUserDevice,
  ClientUserDetail,
  BanDeviceParams,
  UpdateUserStatusParams,
  PaymentChannelListParams,
  PaymentChannel,
  CreatePaymentChannelPayload,
  AdminCreateKycParams,
  AdminUpdateKycParams,
  LuckyDrawActivity,
  LuckyDrawPrize,
  LuckyDrawResult,
  CreateLuckyDrawActivityPayload,
  UpdateLuckyDrawActivityPayload,
  CreateLuckyDrawPrizePayload,
  UpdateLuckyDrawPrizePayload,
  QueryLuckyDrawResultsParams,
  KnowledgeDocument,
  DocumentChunk,
  DocumentChunkDiff,
  DocumentSectionManifest,
  CreateKnowledgeDocPayload,
  UpdateKnowledgeDocPayload,
  QueryKnowledgeDocParams,
} from '@/type/types';

/**
 * 用户相关 API
 */
export const userApi = {
  // 获取用户列表
  getUsers: (params?: PaginationParams) =>
    http.get<PaginatedResponse<AdminUser>>('/v1/admin/user/list', params),

  // 获取用户详情
  getUserById: (id: string) => http.get<User>(`/v1/admin/user/${id}`),

  // 创建用户
  createUser: (data: AdminCreateUser) =>
    http.post<User>('/v1/admin/user/create', data),

  // 更新用户
  updateUser: (id: string, data: Partial<AdminUpdateUser>) =>
    http.patch<AdminUser>(`/v1/admin/user/${id}`, data),

  // 删除用户
  deleteUser: (id: string) => http.delete(`/v1/admin/user/${id}`),
};

/**
 * 客户端用户相关 API
 */
export const clientUserApi = {
  // 获取用户列表
  getUsers: (params?: QueryClientUserParams) =>
    http.get<PaginatedResponse<ClientUserListItem>>(
      '/v1/admin/client-user/list',
      params,
    ),

  // 获取用户设备列表
  getDevices: (userId: string) =>
    http.get<PaginatedResponse<ClientUserDevice>>(
      `/v1/admin/client-user/${userId}/devices`,
    ),

  // 获取用户详情
  getUserById: (id: string) =>
    http.get<ClientUserDetail>(`/v1/admin/client-user/${id}`),

  // 封禁设备
  banDevice: (data: BanDeviceParams) =>
    http.post<User>('/v1/admin/client-user/device/ban', data),

  // 更新用户
  updateUser: (id: string, data: Partial<UpdateUserStatusParams>) =>
    http.patch<AdminUser>(`/v1/admin/client-user/${id}/status`, data),

  // 解封设备
  unbanDevice: (id: string) =>
    http.delete(`/v1/admin/client-user/device/unban/${id}`),
};

/**
 * 商品相关 API
 */
export const productApi = {
  // 获取商品列表
  getProducts: (params?: ProductListParams) =>
    http.get<PaginatedResponse<Product>>('/v1/admin/treasure/list', params),

  // 获取商品详情
  getProductById: (id: string) => http.get<Product>(`/v1/admin/treasure/${id}`),

  // 创建商品
  createProduct: (data: CreateProduct) =>
    http.post<Product>('/v1/admin/treasure/create', data),

  // 更新商品
  updateProduct: (id: string, data: Partial<CreateProduct>) =>
    http.patch<Product>(`/v1/admin/treasure/${id}`, data),

  // 删除商品
  deleteProduct: (id: string) => http.delete(`v1/admin/treasure/${id}`),

  // 更新商品状态
  updateProductState: (id: string, state: number) =>
    http.patch<Product>(`/v1/admin/treasure/${id}/state`, { state }),

  // 更新商品排序
  updateProductOrder: (id: string, sortOrder: number) =>
    http.patch<Product>(`/products/${id}/order`, { sortOrder }),

  pureHomeCache: () => http.post('v1/admin/treasure/purge-home-cache'),
};

/**
 * banner API
 */
export const bannerApi = {
  // 获取 banner 列表
  getList: (params?: BannerListParams) =>
    http.get<PaginatedResponse<Banner>>('/v1/admin/banners/list', params),

  //获取 banner 详情
  getBannerById: (id: string) => http.get<Banner>(`/v1/admin/banners/${id}`),

  // 创建banner
  create: (data: CreateBannerPayload) =>
    http.post<Banner>('/v1/admin/banners/create', data),

  // 更新banner信息
  update: (id: string, data: Partial<CreateBannerPayload>) =>
    http.patch<Banner>(`/v1/admin/banners/${id}`, data),

  // 更新banner状态
  updateState: (id: string, state: number) =>
    http.patch<Banner>(`/v1/admin/banners/${id}/state`, { state }),

  // 删除banner
  delete: (id: string) => http.delete<Banner>(`/v1/admin/banners/${id}`),
};

/**
 * 订单相关 API
 */
export const orderApi = {
  // 获取订单列表
  getList: (params?: OrderListParams) =>
    http.get<PaginatedResponse<Order>>('/v1/admin/order/list', params),

  // 获取订单详情
  getOrderDetailById: (id: string) => http.get<Order>(`/v1/admin/order/${id}`),

  // 更新订单状态
  updateState: (id: string, state: number) =>
    http.patch<Order>(`/v1/admin/order/${id}/status`, {
      status: state,
    }),

  // 删除order
  delete: (id: string) => http.delete<Order>(`/v1/admin/order/${id}`),
};

/**
 * 分类相关 API
 */
export const categoryApi = {
  // 获取分类列表
  getCategories: () => http.get<Category[]>('/v1/admin/category/list'),

  // 获取分类详情
  getCategoryById: (id: string) => http.get<Category>(`/category/${id}`),

  // 创建分类
  createCategory: (data: Partial<Omit<Category, 'productCount'>>) =>
    http.post<Category>('/v1/admin/category/create', data),

  // 更新分类
  updateCategory: (id: string, data: Partial<Category>) =>
    http.patch<Category>(`/v1/admin/category/${id}`, data),

  // 删除分类
  deleteCategory: (id: string) => http.delete(`/v1/admin/category/${id}`),

  // 禁用，启用分类
  toggleCategoryStatus: (id: string) =>
    http.patch<Category>(`/v1/admin/category/${id}/state`),
};

/**
 * 拼团管理 API (Admin)
 */
export const groupApi = {
  // 获取拼团列表
  getList: (params?: import('@/type/types').AdminGroupListParams) =>
    http.get<PaginatedResponse<import('@/type/types').AdminGroupItem>>(
      '/v1/admin/groups/list',
      params,
    ),

  // 获取拼团详情
  getDetail: (groupId: string) =>
    http.get<import('@/type/types').AdminGroupDetail>(
      `/v1/admin/groups/${groupId}`,
    ),
};

/**
 * 夺宝组相关 API
 */
export const treasureApi = {
  // 获取夺宝组列表
  getTreasureGroups: (params?: PaginationParams) =>
    http.get<PaginatedResponse<TreasureGroup>>('/treasure-groups', params),

  // 获取夺宝组详情
  getTreasureGroupById: (id: string) =>
    http.get<TreasureGroup>(`/treasure-groups/${id}`),

  // 创建夺宝组
  createTreasureGroup: (data: Partial<TreasureGroup>) =>
    http.post<TreasureGroup>('/treasure-groups', data),

  // 更新夺宝组
  updateTreasureGroup: (id: string, data: Partial<TreasureGroup>) =>
    http.put<TreasureGroup>(`/treasure-groups/${id}`, data),

  // 删除夺宝组
  deleteTreasureGroup: (id: string) => http.delete(`/treasure-groups/${id}`),

  // 开始/暂停夺宝
  toggleTreasureStatus: (id: string) =>
    http.post(`/treasure-groups/${id}/toggle`),
};

/**
 * 活动专区管理列表页 API
 */
export const actSectionApi = {
  // 获取列表
  getList: (params: PaginationParams) => {
    console.log('Fetching act section list with params:', params);
    return http.get<PaginatedResponse<actSectionWithProducts>>(
      '/v1/admin/act-sections/list',
      params,
    );
  },

  // 获取详情
  getDetail: (id: string) => {
    return http.get<actSectionWithProducts>(`/v1/admin/act-sections/${id}`);
  },

  // 创建
  create: (data: createActSectionPayload) => {
    return http.post('/v1/admin/act-sections/create', data);
  },

  // 更新
  update: (id: string, data: Partial<createActSectionPayload>) => {
    return http.patch(`/v1/admin/act-sections/${id}`, data);
  },

  // 删除
  delete: (id: string) => {
    return http.delete(`/v1/admin/act-sections/${id}`);
  },

  // 绑定商品到活动区域
  bindProduct: (id: string, data: actSectionBindProducts) => {
    return http.post(`/v1/admin/act-sections/${id}/bind`, data);
  },

  // 解绑定商品
  unbindProduct: (id: string, treasureId: string) => {
    return http.delete(`/v1/admin/act-sections/${id}/unbind/${treasureId}`);
  },

  // 更新排序
  /* updateSortOrder: (data: UpdateSortOrderDto) => {
    return request.post('/admin/act-section/sort-order', data);
  },*/
};

/**
 * 支付渠道管理列表页 API
 */
export const paymentChannelApi = {
  // 获取列表
  getList: (params: PaymentChannelListParams) => {
    console.log('Fetching act section list with params:', params);
    return http.get<PaginatedResponse<PaymentChannel>>(
      '/v1/admin/payment/channels/list',
      params,
    );
  },

  // 创建
  create: (data: CreatePaymentChannelPayload) => {
    return http.post('/v1/admin/payment/channels/create', data);
  },

  // 更新
  update: (id: number, data: Partial<CreatePaymentChannelPayload>) => {
    return http.patch(`/v1/admin/payment/channels/${id}`, data);
  },

  // 删除
  delete: (id: number, status: number) => {
    return http.delete(`/v1/admin/payment/channels/${id}/${status}`);
  },
};

/**
 * 优惠券专区 管理列表页 API
 */
export const couponApi = {
  // 获取列表
  getList: (params: CouponListParams) => {
    return http.get<PaginatedResponse<Coupon>>(
      '/v1/admin/coupons/list',
      params,
    );
  },

  // 获取详情
  getDetail: (id: string) => {
    return http.get<Coupon>(`/v1/admin/coupons/${id}`);
  },

  // 创建
  create: (data: CreateCouponPayload) => {
    return http.post('/v1/admin/coupons/create', data);
  },

  // 更新
  update: (id: string, data: Partial<CreateCouponPayload>) => {
    return http.patch(`v1/admin/coupons/${id}`, data);
  },

  // 删除
  delete: (id: string) => {
    return http.delete(`/v1/admin/coupons/${id}`);
  },
};

/**
 * 财务专区 API
 */
export const financeApi = {
  // 获取交易记录列表
  getTransactions: (params: TransactionsListParams) => {
    return http.get<PaginatedResponse<WalletTransaction>>(
      '/v1/admin/finance/transactions',
      params,
    );
  },

  // 获取提现记录列表
  getWithdrawals: (params: WithdrawListParams) => {
    return http.get<PaginatedResponse<WithdrawOrder>>(
      `/v1/admin/finance/withdrawals`,
      params,
    );
  },

  // 提现审核
  withdrawalsAudit: (data: AuditWithdrawPayload) => {
    return http.post('/v1/admin/finance/withdrawals/audit', data);
  },

  // 余额调整
  adjust: (data: Partial<ManualAdjustPayload>) => {
    return http.post(`/v1/admin/finance/adjust`, data);
  },

  // 存款记录列表
  getDeposits: (params: RechargeListParams) => {
    return http.get<PaginatedResponse<RechargeOrder>>(
      '/v1/admin/finance/recharges',
      params,
    );
  },

  // 获取统计数据
  getStatistics: () => {
    return http.get<FinanceStatistics>('/v1/admin/finance/statistics');
  },

  // 同步充值状态
  syncRecharge: (id: string) => {
    return http.post(`/v1/admin/finance/recharge/sync/${id}`);
  },
};

/**
 * 地址管理 API
 */
export const addressApi = {
  // 获取地址列表
  list: (params: QueryListAddressParams) => {
    return http.get<PaginatedResponse<AddressResponse>>(
      '/v1/admin/address/list',
      params,
    );
  },

  // 获取地址详情
  getAddress: (id: string) => {
    return http.get<AddressResponse>(`/v1/admin/address/${id}`);
  },

  // 更新地址
  updateAddress: (id: string, data: UpdateAddress) => {
    return http.post<AddressResponse>(`/v1/admin/address/update/${id}`, data);
  },

  // 删除地址
  deleteAddress: (id: string) => {
    return http.delete(`/v1/admin/address/delete/${id}`);
  },
};

/**
 * region API
 */
export const regionApi = {
  // 获取省份列表
  provinces: () => {
    return http.get<Province[]>('/v1/admin/region/provinces');
  },

  // 获取城市列表
  cities: (provinceId: number) => {
    return http.get<City[]>(`/v1/admin/region/cities/${provinceId}`);
  },

  // 获取区/镇列表
  barangays: (cityId: number) => {
    return http.get<Barangay[]>(`/v1/admin/region/barangays/${cityId}`);
  },
};

/**
 * kyc API
 */
export const kycApi = {
  // 获取 KYC 列表
  getRecords: (params: KycRecordListParams) => {
    return http.get('/v1/admin/kyc/records', params);
  },

  // 获取详情
  getDetail: (id: string) => {
    return http.get(`/v1/admin/kyc/records/${id}`);
  },

  // 审核 (Pass / Reject)
  // 注意：这里 id 通常是 kycId
  audit: (id: string, data: AuditKycParams) => {
    return http.post(`/v1/admin/kyc/${id}/audit`, data);
  },

  /**
   * [增] 管理员手动创建 (直接通过)
   * 场景：线下审核、人工录入
   */
  create: (data: AdminCreateKycParams) => {
    return http.post('/v1/admin/kyc/create', data);
  },

  /**
   * [改] 修正 KYC 信息
   * @param userId 注意这里传的是 userId
   * @param data 修改的数据
   */
  updateInfo: (userId: string, data: AdminUpdateKycParams) => {
    return http.put(`/v1/admin/kyc/update/${userId}`, data);
  },

  /**
   * [撤] 撤销/作废认证 (变回 Rejected)
   * @param userId 目标用户ID
   * @param reason 撤销原因
   */
  revoke: (userId: string, reason: string) => {
    return http.post(`/v1/admin/kyc/revoke/${userId}`, { reason });
  },

  /**
   * [删] 物理删除记录 (重置为 Not Verified)
   * @param userId 目标用户ID
   */
  delete: (userId: string) => {
    return http.delete(`/v1/admin/kyc/delete/${userId}`);
  },
};

/**
 * 认证相关 API
 */
export const authApi = {
  // 登录
  // x-skip-auth-refresh: '1' 告知拦截器跳过 token refresh 逻辑
  // 避免登录失败（凭证错误）时被误当作 token 过期，走 refresh → handleUnauthorized → window.location.href = '/login'
  login: (data: {
    username: string;
    password: string;
    recaptchaToken?: string;
  }) =>
    http.post<LoginResponse>('/v1/auth/admin/login', data, {
      withCredentials: true,
      headers: { 'x-skip-auth-refresh': '1' },
    }),

  // 测试登录（demo/interview 自动登录 via ?test=&code=）
  testLogin: (data: { test: string; code: string }) =>
    http.post<LoginResponse>('/v1/auth/admin/test-login', data, {
      headers: { 'x-skip-auth-refresh': '1' },
    }),

  // 登出
  logout: () => http.post('/v1/auth/admin/logout'),

  // 设置 HTTP-only Cookie（登录成功后调用，由后端写 httpOnly cookie）
  setCookie: (token: string) =>
    http.post<{ ok: boolean }>(
      '/v1/auth/admin/set-cookie',
      { token },
      { withCredentials: true, headers: { 'x-skip-auth-refresh': '1' } },
    ),

  // 清除 HTTP-only Cookie（登出时调用）
  clearCookie: () =>
    http.post<{ ok: boolean }>(
      '/v1/auth/admin/clear-cookie',
      {},
      { withCredentials: true, headers: { 'x-skip-auth-refresh': '1' } },
    ),

  // 刷新 token
  refreshToken: (refreshToken: string) =>
    http.post<{ tokens: { accessToken: string; refreshToken: string } }>(
      '/v1/auth/admin/refresh',
      { refreshToken },
    ),

  // 获取 Grafana SSO Token（用于 admin 面板导航到监控面板）
  getGrafanaToken: () =>
    http.get<{ token: string }>('/v1/auth/admin/grafana-token'),

  // 修改密码
  changePassword: (data: { oldPassword: string; newPassword: string }) =>
    http.post('/auth/change-password', data),

  // 获取当前登录管理员信息（page refresh 后恢复 userInfo）
  getMe: () => http.get<AdminUser>('/v1/auth/admin/me'),
};

/**
 * 文件上传 API
 */
export const uploadApi = {
  // 上传文件
  uploadMedia: (
    file: File,
    onProgress?: (percent: number) => void,
    extraFields?: Record<string, string>,
  ) =>
    http.upload<{ url: string; key: string; blurhash?: string }>(
      '/v1/admin/upload/image',
      file,
      onProgress,
      {
        extraFields,
      },
    ),

  // 批量上传
  uploadMultiple: (files: File[]) => {
    const formData = new FormData();
    files.forEach((file, index) => {
      formData.append(`files[${index}]`, file);
    });
    return http.upload<{ urls: string[] }>('/upload/multiple', formData);
  },
};

/**
 * 数据分析统计 API
 */
export const statsApi = {
  /**
   * GET /v1/admin/stats/overview
   * 返回用户、订单、收入、财务汇总数据
   */
  getOverview: () =>
    http.get<import('@/type/types').StatsOverview>('/v1/admin/stats/overview'),

  /**
   * GET /v1/admin/stats/trend?days=30
   * 返回最近 N 天的订单量 + 用户注册趋势
   */
  getTrend: (days = 30) =>
    http.get<import('@/type/types').StatsTrend>('/v1/admin/stats/trend', {
      days,
    }),
};

/**
 * 操作日志审计 API
 */
export const adminOperationLogApi = {
  // 获取操作日志列表
  getList: (params: import('@/type/types').AdminOperationLogListParams) => {
    const { module, ...rest } = params;
    // 后端按逗号拆分；显式 join 避免 axios 生成 module[]= 形式。
    const moduleParam = Array.isArray(module) ? module.join(',') : module;
    return http.get<
      PaginatedResponse<import('@/type/types').AdminOperationLog>
    >('/v1/admin/operation-logs/list', {
      ...rest,
      ...(moduleParam ? { module: moduleParam } : {}),
    });
  },
  // 获取审计分面（module/action 计数，默认 7 天窗口）
  getFacets: (params?: { days?: number }) =>
    http.get<import('@/type/types').AuditFacets>(
      '/v1/admin/operation-logs/facets',
      params,
    ),
  /** 按「模块 + 目标」查一条资源的完整变更历史（时间倒序） */
  getTargetHistory: (params: {
    module: string;
    target: string;
    limit?: number;
  }) =>
    http.get<{
      list: import('@/type/types').AdminOperationLog[];
      total: number;
      module: string;
      target: string;
    }>('/v1/admin/operation-logs/target-history', params),
};

/**
 * RBAC 角色权限 API
 */
export const rolesApi = {
  /**
   * GET /v1/admin/user/roles-summary
   * 返回所有角色的描述、权限列表、活跃用户人数
   */
  getSummary: () =>
    http.get<import('@/type/types').RoleSummaryItem[]>(
      '/v1/admin/user/roles-summary',
    ),
};

/**
 * 通知/推送管理 API
 */
export const notificationApi = {
  /** GET /v1/admin/notifications/logs — 推送历史（分页） */
  getLogs: (params: import('@/type/types').QueryPushLogParams) =>
    http.get<PaginatedResponse<import('@/type/types').AdminPushLog>>(
      '/v1/admin/notifications/logs',
      params,
    ),

  /** GET /v1/admin/notifications/devices/stats — 设备统计 */
  getDeviceStats: () =>
    http.get<import('@/type/types').DeviceStats>(
      '/v1/admin/notifications/devices/stats',
    ),

  /** POST /v1/admin/notifications/broadcast — 全员广播 */
  sendBroadcast: (data: import('@/type/types').SendBroadcastPayload) =>
    http.post<import('@/type/types').AdminPushLog>(
      '/v1/admin/notifications/broadcast',
      data,
    ),

  /** POST /v1/admin/notifications/targeted — 定向推送 */
  sendTargeted: (data: import('@/type/types').SendTargetedPayload) =>
    http.post<import('@/type/types').AdminPushLog>(
      '/v1/admin/notifications/targeted',
      data,
    ),
};

/**
 * 客服 / IM 聊天管理 API
 */
export const chatApi = {
  /** GET /v1/admin/chat/conversations — 会话列表 */
  getConversations: (
    params: import('@/type/types').QueryConversationsParams,
    config?: RequestConfig,
  ) =>
    http.get<PaginatedResponse<import('@/type/types').ChatConversation>>(
      '/v1/admin/chat/conversations',
      params,
      config,
    ),

  /** GET /v1/admin/chat/conversations/:id/messages — 消息历史 */
  getMessages: (
    conversationId: string,
    params: import('@/type/types').QueryMessagesParams,
    config?: RequestConfig,
  ) =>
    http.get<import('@/type/types').ChatMessagesResult>(
      `/v1/admin/chat/conversations/${conversationId}/messages`,
      params,
      config,
    ),

  /** POST /v1/admin/chat/conversations/:id/reply — 客服回复 */
  reply: (
    conversationId: string,
    data: import('@/type/types').AdminReplyPayload,
  ) =>
    http.post<import('@/type/types').ChatMessage>(
      `/v1/admin/chat/conversations/${conversationId}/reply`,
      data,
    ),

  /** POST /v1/admin/chat/messages/:id/force-recall — 强制撤回 */
  forceRecall: (messageId: string) =>
    http.post<{ success: boolean; messageId: string }>(
      `/v1/admin/chat/messages/${messageId}/force-recall`,
      {},
    ),

  /** PATCH /v1/admin/chat/conversations/:id/close — 关闭会话 */
  closeConversation: (
    conversationId: string,
    data: import('@/type/types').CloseConversationPayload,
  ) =>
    http.patch<{ success: boolean; conversationId: string }>(
      `/v1/admin/chat/conversations/${conversationId}/close`,
      data,
    ),

  /** PATCH /v1/admin/chat/conversations/:id/reopen — 重开已关闭会话 */
  reopenConversation: (
    conversationId: string,
    data: { reason?: string } = {},
  ) =>
    http.patch<{ success: boolean; conversationId: string; status: number }>(
      `/v1/admin/chat/conversations/${conversationId}/reopen`,
      data,
    ),

  /** POST /v1/admin/chat/conversations/:id/claim — 认领排队中的会话 */
  claim: (conversationId: string) =>
    http.post<{ success: boolean; conversationId: string; handlerId: string }>(
      `/v1/admin/chat/conversations/${conversationId}/claim`,
      {},
    ),

  /** PATCH /v1/admin/chat/conversations/:id/handler — 切换 AI/人工 */
  switchHandler: (conversationId: string, mode: 'ai' | 'human') =>
    http.patch<{ success: boolean; mode: string }>(
      `/v1/admin/chat/conversations/${conversationId}/handler`,
      { mode },
    ),

  /** GET /v1/admin/ai-feedback/summary — 反馈分诊汇总 */
  getFeedbackSummary: (params?: import('@/type/types').QueryAiFeedbackParams) =>
    http.get<import('@/type/types').AiFeedbackSummary>(
      '/v1/admin/ai-feedback/summary',
      params,
    ),

  /** POST /v1/admin/ai-feedback — 提交回答标注 */
  submitFeedback: (data: import('@/type/types').CreateAiFeedbackPayload) =>
    http.post<{ id: string }>('/v1/admin/ai-feedback', data),

  /** GET /v1/admin/ai-feedback — 待标注/反馈列表 */
  getFeedbackList: (params: import('@/type/types').QueryAiFeedbackParams) =>
    http.get<{
      list: import('@/type/types').AiFeedbackItem[];
      total: number;
    }>('/v1/admin/ai-feedback', params),

  /** POST /v1/admin/chat/upload-token — 获取媒体上传签名 URL */
  getUploadToken: (fileName: string, fileType: string) =>
    http.post<import('@/type/types').AdminUploadTokenResult>(
      '/v1/admin/chat/upload-token',
      { fileName, fileType },
    ),
};

/**
 * 客服渠道管理 API
 */
export const supportChannelApi = {
  getList: (params: import('@/type/types').QuerySupportChannelsParams) =>
    http.get<import('@/type/types').SupportChannelsResult>(
      '/v1/admin/support-channels',
      params,
    ),

  create: (data: import('@/type/types').CreateSupportChannelPayload) =>
    http.post<import('@/type/types').SupportChannelItem>(
      '/v1/admin/support-channels',
      data,
    ),

  update: (
    id: string,
    data: import('@/type/types').UpdateSupportChannelPayload,
  ) =>
    http.patch<import('@/type/types').SupportChannelItem>(
      `/v1/admin/support-channels/${id}`,
      data,
    ),

  toggle: (id: string, isActive: boolean) =>
    http.patch<import('@/type/types').SupportChannelItem>(
      `/v1/admin/support-channels/${id}/toggle`,
      { isActive },
    ),
};

/**
 * 广告管理 API
 */
export const adsApi = {
  getList: (params: import('@/type/types').QueryAdsParams) =>
    http.get<PaginatedResponse<import('@/type/types').Advertisement>>(
      '/v1/admin/ads',
      params,
    ),
  create: (data: import('@/type/types').CreateAdPayload) =>
    http.post<import('@/type/types').Advertisement>('/v1/admin/ads', data),
  update: (id: string, data: import('@/type/types').UpdateAdPayload) =>
    http.patch<import('@/type/types').Advertisement>(
      `/v1/admin/ads/${id}`,
      data,
    ),
  toggleStatus: (id: string) =>
    http.patch<import('@/type/types').Advertisement>(
      `/v1/admin/ads/${id}/toggle-status`,
      {},
    ),
  remove: (id: string) =>
    http.delete<{ success: boolean }>(`/v1/admin/ads/${id}`),
};

/**
 * 秒杀活动管理 API
 */
export const flashSaleApi = {
  getSessions: () =>
    http.get<{ list: import('@/type/types').FlashSaleSession[] }>(
      '/v1/admin/flash-sale/sessions',
    ),
  createSession: (data: import('@/type/types').CreateFlashSaleSessionPayload) =>
    http.post<import('@/type/types').FlashSaleSession>(
      '/v1/admin/flash-sale/sessions',
      data,
    ),
  updateSession: (
    id: string,
    data: import('@/type/types').UpdateFlashSaleSessionPayload,
  ) =>
    http.patch<import('@/type/types').FlashSaleSession>(
      `/v1/admin/flash-sale/sessions/${id}`,
      data,
    ),
  deleteSession: (id: string) =>
    http.delete<{ success: boolean }>(`/v1/admin/flash-sale/sessions/${id}`),
  getSessionProducts: (sessionId: string) =>
    http.get<{ list: import('@/type/types').FlashSaleProduct[] }>(
      `/v1/admin/flash-sale/sessions/${sessionId}/products`,
    ),
  bindProduct: (
    sessionId: string,
    data: import('@/type/types').BindFlashSaleProductPayload,
  ) =>
    http.post<import('@/type/types').FlashSaleProduct>(
      `/v1/admin/flash-sale/sessions/${sessionId}/products`,
      data,
    ),
  updateProduct: (
    productId: string,
    data: import('@/type/types').UpdateFlashSaleProductPayload,
  ) =>
    http.patch<import('@/type/types').FlashSaleProduct>(
      `/v1/admin/flash-sale/products/${productId}`,
      data,
    ),
  removeProduct: (productId: string) =>
    http.delete<{ success: boolean }>(
      `/v1/admin/flash-sale/products/${productId}`,
    ),
};

/**
 * 系统配置管理 API
 */
export const systemConfigApi = {
  getAll: () =>
    http.get<{ list: import('@/type/types').SystemConfigItem[] }>(
      '/v1/admin/system-config',
    ),
  create: (data: { key: string; value: string }) =>
    http.post<import('@/type/types').SystemConfigItem>(
      '/v1/admin/system-config',
      data,
    ),
  update: (key: string, value: string) =>
    http.patch<import('@/type/types').SystemConfigItem>(
      `/v1/admin/system-config/${key}`,
      { value },
    ),
  delete: (key: string) =>
    http.delete<{ success: boolean }>(`/v1/admin/system-config/${key}`),

  // 语言管理专用 API
  getLocales: () =>
    http.get<{
      list: Array<{
        code: string;
        name: string;
        nativeName: string;
        enabled: boolean;
        isDefault: boolean;
      }>;
    }>('/v1/admin/system-config/locales'),

  toggleLocale: (code: string, enabled: boolean) =>
    http.patch(`/v1/admin/system-config/locales/${code}`, { enabled }),
};

/**
 * 用户登录日志 API
 */
export const loginLogApi = {
  getList: (params: import('@/type/types').QueryLoginLogParams) =>
    http.get<PaginatedResponse<import('@/type/types').UserLoginLog>>(
      '/v1/admin/login-logs/list',
      params,
    ),
};

/**
 * 管理员注册申请 API
 */
export const applicationApi = {
  /** 公开提交申请（无需 token） */
  submit: (data: import('@/type/types').CreateApplicationPayload) =>
    http.post<{ message: string; id: string }>('/v1/auth/admin/apply', data),

  /** 申请列表（SUPER_ADMIN）*/
  getList: (params: import('@/type/types').ApplicationListParams) =>
    http.get<PaginatedResponse<import('@/type/types').AdminApplication>>(
      '/v1/admin/applications',
      params,
    ),

  /** 待审批数量（侧边栏红点）*/
  pendingCount: () =>
    http.get<{ count: number }>(
      '/v1/admin/applications/pending-count',
      undefined,
      {
        trace: false,
        showError: false, // 轮询请求，403（非 SUPER_ADMIN）静默处理，不弹 toast
      },
    ),

  /** 审批通过 */
  approve: (id: string) =>
    http.patch<{ message: string }>(`/v1/admin/applications/${id}/approve`),

  /** 审批拒绝 */
  reject: (id: string, reviewNote?: string) =>
    http.patch<{ message: string }>(`/v1/admin/applications/${id}/reject`, {
      reviewNote,
    }),
};

/**
 * 福利抽奖管理 API
 */

type LuckyDrawPrizeResponse = Omit<
  LuckyDrawPrize,
  'probability' | 'prizeValue'
> & {
  probability: number | string;
  prizeValue: number | string | null;
};

type LuckyDrawActivityResponse = {
  id: string;
  createdAt: number | string;
  title: string;
  description: string | null;
  treasureId: string | null;
  treasureName?: string | null;
  status: number;
  startAt: number | string | null;
  endAt: number | string | null;
  prizes?: LuckyDrawPrizeResponse[];
  prizesCount?: number;
  ticketsCount?: number;
};

type LuckyDrawResultResponse = {
  id: string;
  createdAt: number | string;
  userId: string;
  userNickname: string | null;
  userAvatar: string | null;
  prizeId: string;
  prizeName: string;
  prizeType: number;
  activityId: string;
  activityTitle: string | null;
  orderId: string;
  couponName?: string | null;
  treasureName?: string | null;
  prizeSnapshot: unknown;
};

const toTimestamp = (
  value: number | string | null | undefined,
): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.getTime();
};

const toLuckyDrawNumber = (
  value: number | string | null | undefined,
): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isNaN(parsed) ? null : parsed;
};

const normalizeLuckyDrawPrize = (
  prize: LuckyDrawPrizeResponse,
): LuckyDrawPrize => ({
  ...prize,
  probability: toLuckyDrawNumber(prize.probability) ?? 0,
  prizeValue: toLuckyDrawNumber(prize.prizeValue),
});

const normalizeLuckyDrawActivity = (
  activity: LuckyDrawActivityResponse,
): LuckyDrawActivity => ({
  id: activity.id,
  createdAt: toTimestamp(activity.createdAt) ?? Date.now(),
  title: activity.title,
  description: activity.description,
  treasureId: activity.treasureId,
  treasureName: activity.treasureName ?? null,
  status: activity.status,
  startAt: toTimestamp(activity.startAt),
  endAt: toTimestamp(activity.endAt),
  prizes: activity.prizes?.map(normalizeLuckyDrawPrize),
  prizesCount: activity.prizesCount ?? activity.prizes?.length ?? 0,
  ticketsCount: activity.ticketsCount ?? 0,
});

const normalizeLuckyDrawResult = (
  result: LuckyDrawResultResponse,
): LuckyDrawResult => ({
  ...result,
  createdAt: toTimestamp(result.createdAt) ?? Date.now(),
  prizeType: result.prizeType as LuckyDrawResult['prizeType'],
});

export const luckyDrawApi = {
  // ── 活动 ──────────────────────────────────────────────────────
  listActivities: async (params?: PaginationParams) => {
    const data = await http.get<{
      list: LuckyDrawActivityResponse[];
      total: number;
      page?: number;
      pageSize?: number;
    }>('/v1/admin/lucky-draw/activities', params);

    const page = params?.page ?? data.page ?? 1;
    const pageSize =
      (params?.pageSize ?? data.pageSize ?? data.list.length) || 20;

    return {
      list: data.list.map(normalizeLuckyDrawActivity),
      total: data.total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(data.total / Math.max(pageSize, 1))),
    };
  },

  getActivity: async (id: string) => {
    const data = await http.get<LuckyDrawActivityResponse>(
      `/v1/admin/lucky-draw/activities/${id}`,
    );

    return normalizeLuckyDrawActivity(data);
  },

  createActivity: (data: CreateLuckyDrawActivityPayload) =>
    http.post<{ id: string }>('/v1/admin/lucky-draw/activities', data),

  updateActivity: (id: string, data: UpdateLuckyDrawActivityPayload) =>
    http.patch<{ success: boolean }>(
      `/v1/admin/lucky-draw/activities/${id}`,
      data,
    ),

  deleteActivity: (id: string) =>
    http.delete<{ success: boolean }>(`/v1/admin/lucky-draw/activities/${id}`),

  // ── 奖品 ──────────────────────────────────────────────────────
  listPrizes: async (activityId: string) => {
    const data = await http.get<LuckyDrawPrizeResponse[]>(
      `/v1/admin/lucky-draw/activities/${activityId}/prizes`,
    );

    const list = data.map(normalizeLuckyDrawPrize);

    return {
      list,
      total: list.length,
      page: 1,
      pageSize: list.length || 1,
      totalPages: 1,
    };
  },

  createPrize: (data: CreateLuckyDrawPrizePayload) =>
    http.post<{ id: string }>('/v1/admin/lucky-draw/prizes', data),

  updatePrize: (id: string, data: UpdateLuckyDrawPrizePayload) =>
    http.patch<{ success: boolean }>(`/v1/admin/lucky-draw/prizes/${id}`, data),

  deletePrize: (id: string) =>
    http.delete<{ success: boolean }>(`/v1/admin/lucky-draw/prizes/${id}`),

  // ── 抽奖结果 ──────────────────────────────────────────────────
  listResults: async (params: QueryLuckyDrawResultsParams) => {
    if (!params.activityId) {
      return {
        list: [],
        total: 0,
        page: params.page ?? 1,
        pageSize: params.pageSize ?? 20,
        totalPages: 1,
      } as PaginatedResponse<LuckyDrawResult>;
    }

    const data = await http.get<{
      list: LuckyDrawResultResponse[];
      total: number;
      page: number;
      pageSize: number;
    }>(`/v1/admin/lucky-draw/activities/${params.activityId}/results`, {
      page: params.page,
      pageSize: params.pageSize,
    });

    return {
      list: data.list.map(normalizeLuckyDrawResult),
      total: data.total,
      page: data.page,
      pageSize: data.pageSize,
      totalPages: Math.max(
        1,
        Math.ceil(data.total / Math.max(data.pageSize, 1)),
      ),
    };
  },
};

/**
 * Knowledge Base (RAG) API
 */
export const knowledgeApi = {
  /** List documents (paginated, filterable) */
  list: (params?: QueryKnowledgeDocParams) =>
    http.get<PaginatedResponse<KnowledgeDocument>>(
      '/v1/admin/rag/documents',
      params,
    ),

  /** Get document by ID */
  getById: (id: string) =>
    http.get<KnowledgeDocument>(`/v1/admin/rag/documents/${id}`),

  /** Create a new document */
  create: (data: CreateKnowledgeDocPayload) =>
    http.post<KnowledgeDocument>('/v1/admin/rag/documents', data),

  /** Update document */
  update: (id: string, data: UpdateKnowledgeDocPayload) =>
    http.patch<KnowledgeDocument>(`/v1/admin/rag/documents/${id}`, data),

  /** Soft delete document */
  delete: (id: string) => http.delete(`/v1/admin/rag/documents/${id}`),

  /** Upload .md or .pdf file (multipart) */
  upload: (
    file: File,
    extraFields?: Record<string, string>,
    onProgress?: (percent: number) => void,
  ) =>
    http.upload<{ document: KnowledgeDocument; action: 'created' | 'updated' }>(
      '/v1/admin/rag/documents/upload',
      file,
      onProgress,
      { extraFields },
    ),

  /** Get chunks for a document（默认当前 activeVersion，可指定历史版本） */
  getChunks: (documentId: string, version?: number) =>
    http.get<DocumentChunk[]>(
      `/v1/admin/rag/documents/${documentId}/chunks`,
      version != null ? { version } : undefined,
    ),
  /** Get the section manifest of the active version */
  getSections: (documentId: string) =>
    http.get<DocumentSectionManifest>(
      `/v1/admin/rag/documents/${documentId}/sections`,
    ),
  /** Server-side diff of the two latest chunk versions */
  getChunksDiff: (documentId: string) =>
    http.get<DocumentChunkDiff>(
      `/v1/admin/rag/documents/${documentId}/chunks/diff`,
    ),

  /** Re-chunk and re-embed a document */
  reindex: (documentId: string) =>
    http.post<{
      queued: boolean;
      chunksCreated: number;
      documentVersion: number;
      /** 未入队原因（如正文为空）；queued=true 时为空 */
      error?: string;
    }>(`/v1/admin/rag/documents/${documentId}/reindex`),

  /** Bulk reindex all active documents */
  reindexAll: () =>
    http.post<{
      total: number;
      submitted: number;
      failed: number;
    }>('/v1/admin/rag/documents/reindex-all'),

  /** Process chunk step (parsed → chunked) */
  processChunk: (id: string) =>
    http.post<{ chunksCreated: number }>(
      `/v1/admin/rag/documents/${id}/process/chunk`,
    ),

  /** Process embed step (chunked → embedded) */
  processEmbed: (id: string) =>
    http.post<void>(`/v1/admin/rag/documents/${id}/process/embed`),

  /** Get process status */
  getProcessStatus: (id: string) =>
    http.get<{
      status: string;
      chunkInfo: { total: number; embedded: number; pending: number } | null;
    }>(`/v1/admin/rag/documents/${id}/process/status`),

  /** Get distinct domains for filter dropdown */
  getDomains: () => http.get<string[]>('/v1/admin/rag/documents/meta/domains'),

  /** Get quality statistics */
  qualityStats: () =>
    http.get<{
      total: number;
      needReview: number;
      flagged: number;
      byScore: {
        excellent: number;
        good: number;
        fair: number;
        suspicious: number;
      };
      /** 解析质量口径：只统计有四项检查明细的文档，其余如实标为未采集。 */
      parseQuality: {
        collected: number;
        passed: number;
        failed: number;
        notCollected: number;
      };
      /** 已复核文档数（复核版本 = 当前版本）。 */
      reviewed: number;
      /**
       * 有效性：来自最近一次已完成评测（LIVE / EXTERNAL）的检索证据。
       * 没有可用样本时如实标未采集，不伪造 0 或百分比。
       */
      effectiveness: {
        status: 'pendingMetric' | 'collected';
        collected: boolean;
        note: string;
        runId?: string;
        runFinishedAt?: string | null;
        sampleCount?: number;
        retrievalHits?: number;
        retrievalHitRate?: number | null;
        citationCorrect?: number;
        citationCorrectRate?: number | null;
      };
      recentFlags: Array<{
        documentId: string;
        title: string;
        score: number | null;
        flags: string | null;
        parsedAt: string;
        reviewed?: boolean;
        reviewedAt?: string | null;
        reviewedBy?: string | null;
        reviewNote?: string | null;
      }>;
      recentUpdated: Array<{
        documentId: string;
        title: string;
        score: number | null;
        flags: string | null;
        /** 生效版本（正在对外服务） */
        activeVersion: number;
        /** 最新写入版本（可能尚未激活） */
        version: number;
        /** 四项检查明细；null = 旧数据，未采集 */
        parseChecks: Partial<
          Record<
            'truncation' | 'retentionRate' | 'encoding' | 'emptyContent',
            { passed: boolean; detail?: string; rate?: number }
          >
        > | null;
        updatedAt: string;
        reviewed?: boolean;
        reviewedAt?: string | null;
        reviewedBy?: string | null;
        reviewNote?: string | null;
      }>;
    }>('/v1/admin/rag/documents/quality-stats'),

  /** 对当前正文重跑四项解析质量检查（清除旧复核标记） */
  recomputeQuality: (documentId: string) =>
    http.post(`/v1/admin/rag/documents/${documentId}/quality/recompute`, {}),

  /** 标记当前版本已人工复核；正文更新后复核自动失效 */
  reviewQuality: (documentId: string, data?: { note?: string }) =>
    http.post(
      `/v1/admin/rag/documents/${documentId}/quality/review`,
      data ?? {},
    ),

  /** Get dual-source diff for a document (pdf-parse vs Unstructured) */
  getDiff: (documentId: string) =>
    http.get<import('@/type/types').DiffResponse>(
      `/v1/admin/rag/documents/${documentId}/diff`,
    ),

  /** Update document content after manual review (triggers re-chunk + re-embed) */
  updateContent: (documentId: string, content: string) =>
    http.patch<import('@/type/types').KnowledgeDocument>(
      `/v1/admin/rag/documents/${documentId}/content`,
      { content },
    ),

  // ---- 正文版本快照 ----

  /** GET /documents/:id/versions — 快照列表（版本倒序，游标分页） */
  listVersions: (
    documentId: string,
    params?: { cursor?: number; pageSize?: number },
  ) =>
    http.get<
      import('@/type/types').VersionListResponse<
        import('@/type/types').KnowledgeDocumentVersionSummary
      >
    >(`/v1/admin/rag/documents/${documentId}/versions`, params),

  /** GET /documents/:id/versions/:version — 单版本（含正文） */
  getVersion: (documentId: string, version: number) =>
    http.get<import('@/type/types').KnowledgeDocumentVersion>(
      `/v1/admin/rag/documents/${documentId}/versions/${version}`,
    ),

  /** GET /documents/:id/versions/:version/diff — 快照 vs 当前正文 */
  diffVersion: (documentId: string, version: number) =>
    http.get<import('@/type/types').KnowledgeDocumentVersionDiff>(
      `/v1/admin/rag/documents/${documentId}/versions/${version}/diff`,
    ),

  /**
   * POST /documents/:id/versions/:version/rollback — 以旧正文创建新版本。
   * expectedVersion 不匹配时返回 409（别人先改了）。
   */
  rollbackVersion: (
    documentId: string,
    version: number,
    data: { expectedVersion: number; reason?: string },
  ) =>
    http.post<import('@/type/types').KnowledgeDocument>(
      `/v1/admin/rag/documents/${documentId}/versions/${version}/rollback`,
      data,
    ),
};

/**
 * KB Generation Candidates API (M2b 审核台)
 *
 * 所有「生效」动作由后端应用服务统一写入口完成；
 * 前端只负责选择、改派、填理由。
 */
export const kbCandidatesApi = {
  /** List candidates with queue stats */
  list: (params?: import('@/type/types').QueryKbCandidatesParams) =>
    http.get<import('@/type/types').KbCandidateListResponse>(
      '/v1/admin/kb-candidates',
      params,
    ),

  /** Candidate detail with source document summary */
  getById: (id: string) =>
    http.get<import('@/type/types').KbGenerationCandidateDetail>(
      `/v1/admin/kb-candidates/${id}`,
    ),

  /** Approve and apply a candidate */
  approve: (id: string, data: { targetDomain?: string; text?: string } = {}) =>
    http.post<import('@/type/types').KbGenerationCandidateDetail>(
      `/v1/admin/kb-candidates/${id}/approve`,
      data,
    ),

  /** Reject a candidate (reason required) */
  reject: (id: string, reason: string) =>
    http.post<import('@/type/types').KbGenerationCandidateDetail>(
      `/v1/admin/kb-candidates/${id}/reject`,
      { reason },
    ),

  /** Retarget an INTENT_EXAMPLE candidate */
  retarget: (id: string, targetDomain: string) =>
    http.post<import('@/type/types').KbGenerationCandidateDetail>(
      `/v1/admin/kb-candidates/${id}/retarget`,
      { targetDomain },
    ),

  /** Batch approve/reject (same kind, max 50, confirm=true) */
  batch: (data: {
    ids: string[];
    action: 'approve' | 'reject';
    confirm: boolean;
    reason?: string;
    allowDomainGrowth?: boolean;
    includeNeedsReview?: boolean;
  }) =>
    http.post<import('@/type/types').KbBatchResult>(
      '/v1/admin/kb-candidates/batch',
      data,
    ),

  /** Roll back one auto-applied keyword candidate */
  rollbackKeyword: (id: string) =>
    http.post<{ documentId: string; keywords: string[] }>(
      `/v1/admin/kb-candidates/${id}/rollback-keyword`,
    ),

  /**
   * 撤销已批准/已应用的候选：KEYWORD 走 30 天回滚，
   * INTENT_EXAMPLE / GOLDEN_QUERY 走 7 天窗口，状态回到 PENDING。
   */
  undoApprove: (id: string, data: { reason?: string } = {}) =>
    http.post<import('@/type/types').KbGenerationCandidateDetail>(
      `/v1/admin/kb-candidates/${id}/undo-approve`,
      data,
    ),

  /** 把已驳回的候选放回待审（PENDING） */
  reopen: (id: string) =>
    http.post<import('@/type/types').KbGenerationCandidateDetail>(
      `/v1/admin/kb-candidates/${id}/reopen`,
      {},
    ),

  /** Recent generation runs of a document */
  runs: (documentId: string) =>
    http.get<import('@/type/types').KbGenerationRun[]>(
      `/v1/admin/kb-candidates/runs/${documentId}`,
    ),

  /** Force a new generation run for a document */
  regenerate: (documentId: string) =>
    http.post<{ enqueued: boolean; runId?: string; reason?: string }>(
      `/v1/admin/kb-candidates/documents/${documentId}/regenerate`,
    ),
};

/** Service Health API */
export const serviceHealthApi = {
  /** Check all backend service health status */
  check: () =>
    http.get<{
      services: Array<{
        name: string;
        available: boolean;
        label: string;
        description: string;
        details?: Record<string, any>;
      }>;
      allAvailable: boolean;
    }>('/v1/admin/services/health'),
};

/**
 * AI Prompt Management API
 */
export const aiPromptApi = {
  /** List prompts (paginated, filterable) */
  list: (params?: import('@/type/types').QueryPromptParams) =>
    http.get<PaginatedResponse<import('@/type/types').KnowledgePrompt>>(
      '/v1/admin/ai-prompt',
      params,
    ),

  /** Get prompt by ID with version history */
  getById: (id: string) =>
    http.get<import('@/type/types').KnowledgePrompt>(
      `/v1/admin/ai-prompt/${id}`,
    ),

  /** Create a new prompt */
  create: (data: import('@/type/types').CreatePromptPayload) =>
    http.post<import('@/type/types').KnowledgePrompt>(
      '/v1/admin/ai-prompt',
      data,
    ),

  /** Update prompt metadata */
  update: (id: string, data: import('@/type/types').UpdatePromptPayload) =>
    http.put<import('@/type/types').KnowledgePrompt>(
      `/v1/admin/ai-prompt/${id}`,
      data,
    ),

  /** Archive a prompt (soft delete) */
  delete: (id: string) => http.delete(`/v1/admin/ai-prompt/${id}`),

  // ---- Versions ----

  /** List versions for a prompt */
  getVersions: (promptId: string) =>
    http.get<import('@/type/types').KnowledgePromptVersion[]>(
      `/v1/admin/ai-prompt/${promptId}/versions`,
    ),

  /** Create a new prompt version */
  createVersion: (
    promptId: string,
    data: import('@/type/types').CreatePromptVersionPayload,
  ) =>
    http.post<import('@/type/types').KnowledgePromptVersion>(
      `/v1/admin/ai-prompt/${promptId}/versions`,
      data,
    ),

  /** Activate a specific version */
  activateVersion: (promptId: string, version: number) =>
    http.put(`/v1/admin/ai-prompt/${promptId}/activate/${version}`),

  /** Roll back to the greatest version below the active one */
  rollbackVersion: (promptId: string) =>
    http.post<{
      promptId: string;
      previousVersion: number;
      activeVersion: number;
    }>(`/v1/admin/ai-prompt/${promptId}/rollback`),

  /** Diff two versions */
  diffVersions: (promptId: string, v1: number, v2: number) =>
    http.get<import('@/type/types').PromptDiffResult>(
      `/v1/admin/ai-prompt/${promptId}/versions/${v1}/diff/${v2}`,
    ),

  // ---- Test ----

  /** Run a manual test against the prompt */
  runTest: (promptId: string, testQuery: string) =>
    http.post(`/v1/admin/ai-prompt/${promptId}/test`, { testQuery }),

  // ---- Metrics ----

  /** Get per-version metrics comparison */
  getMetrics: (promptId: string) =>
    http.get<import('@/type/types').PromptMetrics>(
      `/v1/admin/ai-prompt/${promptId}/metrics`,
    ),

  // ---- Templates & Tools ----

  /** Get all available prompt template metadata */
  getTemplates: () =>
    http.get<{ templates: import('@/type/types').PromptTemplateMeta[] }>(
      '/v1/admin/ai-prompt/templates',
    ),

  /** Get a specific prompt template by domain */
  getTemplate: (domain: string) =>
    http.get<import('@/type/types').PromptTemplateResponse>(
      `/v1/admin/ai-prompt/templates/${domain}`,
    ),

  /** Get tools for a domain (or all tools if no domain specified) */
  getTools: (domain?: string) =>
    http.get<import('@/type/types').PromptToolsResponse>(
      `/v1/admin/ai-prompt/tools${domain ? `?domain=${domain}` : ''}`,
    ),
};

/** Intent Examples API */
export const intentExamplesApi = {
  /** Get all domains with their example sentences */
  getAll: () =>
    http.get<import('@/type/types').IntentExampleGroup[]>(
      '/v1/admin/intent-examples',
    ),

  /** Get example sentences for a specific domain */
  getByDomain: (domain: string) =>
    http.get<import('@/type/types').IntentExampleGroup>(
      `/v1/admin/intent-examples/${domain}`,
    ),

  /** Create a new intent domain with example sentences */
  createDomain: (data: import('@/type/types').CreateIntentExamplesPayload) =>
    http.post<import('@/type/types').UpdateIntentExamplesResponse>(
      '/v1/admin/intent-examples',
      data,
    ),

  /** Update example sentences for a domain (triggers re-embedding). Supports append/replace mode. */
  updateDomain: (
    domain: string,
    data: import('@/type/types').UpdateIntentExamplesPayload,
  ) =>
    http.put<import('@/type/types').UpdateIntentExamplesResponse>(
      `/v1/admin/intent-examples/${domain}`,
      data,
    ),

  /** Re-generate embeddings for a domain */
  reindexDomain: (domain: string) =>
    http.post<import('@/type/types').UpdateIntentExamplesResponse>(
      `/v1/admin/intent-examples/${domain}/reindex`,
    ),

  // ---- 域配置版本快照 ----

  /** GET /:domain/versions — 配置快照列表（版本倒序，游标分页） */
  listVersions: (
    domain: string,
    params?: { cursor?: number; pageSize?: number },
  ) =>
    http.get<
      import('@/type/types').VersionListResponse<
        import('@/type/types').IntentExampleVersionSummary
      >
    >(`/v1/admin/intent-examples/${domain}/versions`, params),

  /** GET /:domain/versions/:version — 单版本（含 sentences JSON） */
  getVersion: (domain: string, version: number) =>
    http.get<import('@/type/types').IntentExampleVersion>(
      `/v1/admin/intent-examples/${domain}/versions/${version}`,
    ),

  /**
   * POST /:domain/versions/:version/rollback — 按快照重建域例句并重向量化。
   * expectedVersion 不匹配时返回 409。
   */
  rollbackVersion: (
    domain: string,
    version: number,
    data: { expectedVersion: number; reason?: string },
  ) =>
    http.post<import('@/type/types').UpdateIntentExamplesResponse>(
      `/v1/admin/intent-examples/${domain}/versions/${version}/rollback`,
      data,
    ),

  /** Test intent classification with a sample input */
  testClassification: (
    data: import('@/type/types').TestClassificationPayload,
  ) =>
    http.post<import('@/type/types').TestClassificationResponse>(
      '/v1/admin/intent-examples/test',
      data,
    ),
};

/**
 * AI Operations — 队列 / 流程版本 / 用量 / 记忆
 */
export const aiOpsApi = {
  /** GET /v1/admin/ai-eval/annotations/queue — 当前管理员标注队列 */
  getAnnotationQueue: (
    status: 'pending' | 'done' | 'all' = 'all',
    options: {
      traffic?: import('@/type/types').AiAnnotationTraffic;
      runId?: string;
    } = {},
  ) =>
    http.get<{
      rows: import('@/type/types').AiAnnotationRow[];
      total: number;
      done: number;
      meta?: {
        source: 'production' | 'run';
        runId?: string;
        traffic?: import('@/type/types').AiAnnotationTraffic;
        sampledConversations?: number;
        reason?: string;
      };
    }>('/v1/admin/ai-eval/annotations/queue', {
      status,
      ...(options.traffic ? { traffic: options.traffic } : {}),
      ...(options.runId ? { runId: options.runId } : {}),
    }),
  /** PATCH /v1/admin/ai-eval/annotations/:caseId/:turn — 保存标注 */
  saveAnnotation: (
    caseId: string,
    turn: number,
    labels: import('@/type/types').AiAnnotationLabels,
  ) =>
    http.patch<import('@/type/types').AiAnnotationRow>(
      `/v1/admin/ai-eval/annotations/${encodeURIComponent(caseId)}/${turn}`,
      labels,
    ),
  /** POST /v1/admin/ai-eval/annotations/promote — 会话轮次提升为校准样本 */
  promoteAnnotation: (data: {
    conversationId: string;
    turn: number;
    expect: string | Record<string, unknown>;
  }) =>
    http.post<import('@/type/types').CalibrationSamplePromotion>(
      '/v1/admin/ai-eval/annotations/promote',
      data,
    ),
  /** GET /v1/admin/ai-eval/annotations/export — 导出 JSONL（兼容离线脚本） */
  exportAnnotations: () =>
    http.get<{ jsonl: string }>('/v1/admin/ai-eval/annotations/export'),
  /** GET /v1/admin/ai-eval/annotations/calibration — 会话集口径判官校准 */
  getConversationCalibration: () =>
    http.get<import('@/type/types').ConversationCalibration>(
      '/v1/admin/ai-eval/annotations/calibration',
    ),
  /** GET /v1/admin/ai-eval/annotations/calibration/samples — 样本级判官校准 */
  getSampleCalibration: (runId?: string) =>
    http.get<import('@/type/types').SampleCalibration>(
      '/v1/admin/ai-eval/annotations/calibration/samples',
      runId ? { runId } : undefined,
    ),
  /** GET /v1/admin/ai-eval/reports — 定时评测报告 */
  getEvalReports: (limit = 20) =>
    http.get<import('@/type/types').AiEvalReportSummary[]>(
      '/v1/admin/ai-eval/reports',
      { limit },
    ),
  /** GET /v1/admin/ai-eval/reports/latest — 最新评测报告 */
  getLatestEvalReport: () =>
    http.get<import('@/type/types').AiEvalReportSummary | null>(
      '/v1/admin/ai-eval/reports/latest',
    ),
  /** GET /v1/admin/ai-eval/reports/trend — 评测运行指标趋势 */
  getEvalReportTrend: (days = 30) =>
    http.get<import('@/type/types').AiEvalReportTrendPoint[]>(
      '/v1/admin/ai-eval/reports/trend',
      { days },
    ),
  /** GET /v1/admin/ai-ops/trends — 运营指标日快照趋势 */
  getOpsTrends: (days = 30) =>
    http.get<import('@/type/types').AiOpsTrendResponse>(
      '/v1/admin/ai-ops/trends',
      { days },
    ),
  /** POST /v1/admin/ai-analysis/runs — 跑一个 UTC 日窗口 */
  runAnalysis: (
    date?: string,
    trafficScope?: import('@/type/types').AiTrafficScope,
  ) =>
    http.post<import('@/type/types').AiAnalysisRunRow>(
      '/v1/admin/ai-analysis/runs',
      {
        ...(date ? { date } : {}),
        ...(trafficScope ? { trafficScope } : {}),
      },
    ),
  /** GET /v1/admin/ai-analysis/runs — 分析运行记录 */
  getAnalysisRuns: (
    limit = 20,
    trafficScope?: import('@/type/types').AiTrafficScope,
  ) =>
    http.get<import('@/type/types').AiAnalysisRunRow[]>(
      '/v1/admin/ai-analysis/runs',
      { limit, ...(trafficScope ? { trafficScope } : {}) },
    ),
  /** GET /v1/admin/ai-analysis/metrics — 指标窗口 */
  getAnalysisMetrics: (
    date?: string,
    trafficScope?: import('@/type/types').AiTrafficScope,
  ) =>
    http.get<{
      windowStart: string | null;
      trafficScope?: import('@/type/types').AiTrafficScope;
      metrics: import('@/type/types').AiMetricWindowRow[];
      excluded?: import('@/type/types').AiAnalysisMetricExclusion | null;
      scopeCounts?: import('@/type/types').AiAnalysisScopeCounts | null;
    }>(
      '/v1/admin/ai-analysis/metrics',
      date || trafficScope
        ? {
            ...(date ? { date } : {}),
            ...(trafficScope ? { trafficScope } : {}),
          }
        : undefined,
    ),
  /** GET /v1/admin/ai-analysis/events — 问题事件 */
  getAnalysisEvents: (params: {
    date?: string;
    type?: string;
    page?: number;
    pageSize?: number;
    trafficScope?: import('@/type/types').AiTrafficScope;
  }) =>
    http.get<{
      windowStart: string | null;
      trafficScope?: import('@/type/types').AiTrafficScope;
      list: import('@/type/types').AiProblemEventRow[];
      total: number;
    }>('/v1/admin/ai-analysis/events', params),
  /** GET /v1/admin/ai-analysis/clusters — 问题簇 */
  getAnalysisClusters: (params?: {
    status?: string;
    page?: number;
    trafficScope?: import('@/type/types').AiTrafficScope;
  }) =>
    http.get<{
      trafficScope?: import('@/type/types').AiTrafficScope;
      list: import('@/type/types').AiProblemClusterRow[];
      total: number;
    }>('/v1/admin/ai-analysis/clusters', params),
  /** GET /v1/admin/ai-analysis/clusters/:id */
  getAnalysisCluster: (id: string) =>
    http.get<import('@/type/types').AiProblemClusterDetail>(
      `/v1/admin/ai-analysis/clusters/${id}`,
    ),
  /** PATCH /v1/admin/ai-analysis/clusters/:id */
  updateAnalysisCluster: (
    id: string,
    data: {
      status?: string;
      ownerAdminId?: string | null;
      fixType?: string | null;
      suggestedCause?: string | null;
    },
  ) => http.patch(`/v1/admin/ai-analysis/clusters/${id}`, data),
  /** POST /v1/admin/ai-analysis/clusters/:id/regression */
  createClusterRegression: (
    id: string,
    data: { datasetId: string; expected: string },
  ) => http.post(`/v1/admin/ai-analysis/clusters/${id}/regression`, data),
  /** GET /v1/admin/ai-analysis/alerts */
  getAnalysisAlerts: (params?: { status?: string; page?: number }) =>
    http.get<{
      list: import('@/type/types').AiAnalysisAlertRow[];
      total: number;
    }>('/v1/admin/ai-analysis/alerts', params),
  /** PATCH /v1/admin/ai-analysis/alerts/:id/ack */
  ackAnalysisAlert: (id: string) =>
    http.patch(`/v1/admin/ai-analysis/alerts/${id}/ack`, {}),
  /** GET /v1/admin/ai-ops/features — 功能开关只读视图 */
  getFeatures: () =>
    http.get<import('@/type/types').AiOpsFeatures>('/v1/admin/ai-ops/features'),
  getQueues: () =>
    http.get<
      | import('@/type/types').AiQueueStats[]
      | { queues: import('@/type/types').AiQueueStats[] }
    >('/v1/admin/queues'),
  pauseQueue: (queueName: string) =>
    http.patch('/v1/admin/queues/pause', { queueName }),
  resumeQueue: (queueName: string) =>
    http.patch('/v1/admin/queues/resume', { queueName }),
  cleanQueue: (queueName: string, grace = 86_400_000) =>
    http.delete('/v1/admin/queues/clean', {
      params: { queueName, grace },
    }),

  getAiFailed: (limit = 50) =>
    http.get<import('@/type/types').AiFailedJob[]>(
      '/v1/admin/queues/ai/failed',
      { limit },
    ),
  replayAiJob: (messageId: string) =>
    http.post(`/v1/admin/queues/ai/${messageId}/replay`),

  getOutbox: (status?: string, limit = 50) =>
    http.get<{
      items: import('@/type/types').AiOutboxItem[];
      limit: number;
    }>('/v1/admin/queues/ai/outbox', {
      ...(status ? { status } : {}),
      limit,
    }),
  replayOutbox: (messageId: string) =>
    http.post(`/v1/admin/queues/ai/outbox/${messageId}/replay`),

  getFlowDefinitions: (flowType?: string) =>
    http.get<import('@/type/types').AiFlowDefinition[]>(
      '/v1/admin/ai-flows/definitions',
      flowType ? { flowType } : undefined,
    ),
  getFlowDefinition: (id: string) =>
    http.get<import('@/type/types').AiFlowDefinitionDetail>(
      `/v1/admin/ai-flows/definitions/${id}`,
    ),
  getFlowBindings: (conversationId: string) =>
    http.get<import('@/type/types').AiFlowBinding[]>(
      '/v1/admin/ai-flows/bindings',
      { conversationId },
    ),
  getFlowAudit: (params: {
    conversationId?: string;
    flowType?: string;
    limit?: number;
  }) =>
    http.get<import('@/type/types').AiFlowAudit[]>(
      '/v1/admin/ai-flows/audit',
      params,
    ),
  switchFlow: (data: {
    conversationId: string;
    toVersionId: string;
    flowType?: string;
    reason?: string;
  }) => http.post('/v1/admin/ai-flows/switch', data),
  rollbackFlowState: (data: {
    conversationId: string;
    checkpointId: string;
    flowType?: string;
    reason?: string;
  }) => http.post('/v1/admin/ai-flows/rollback-state', data),

  rollbackFlow: (data: {
    conversationId: string;
    toVersionId: string;
    flowType?: string;
    reason?: string;
  }) => http.post('/v1/admin/ai-flows/rollback-definition', data),
  bindFlow: (data: {
    conversationId: string;
    flowType: string;
    threadId?: string;
  }) => http.post('/v1/admin/ai-flows/bind', data),

  getUsageSummary: (params?: { from?: string; to?: string }) =>
    http.get<import('@/type/types').AiUsageSummary>(
      '/v1/admin/ai-usage/summary',
      params,
    ),
  getUsageUsers: (params?: {
    from?: string;
    to?: string;
    page?: number;
    pageSize?: number;
    keyword?: string;
  }) =>
    http.get<{
      list: import('@/type/types').AiUsageUser[];
      total: number;
      page: number;
      pageSize: number;
    }>('/v1/admin/ai-usage/users', params),
  getUserUsage: (userId: string, params?: { from?: string; to?: string }) =>
    http.get<import('@/type/types').AiUsageUserDetail>(
      `/v1/admin/ai-usage/users/${userId}`,
      params,
    ),

  getTraces: (
    params?: {
      conversationId?: string;
      intent?: string;
      page?: number;
      pageSize?: number;
    },
    config?: { showError?: boolean },
  ) =>
    http.get<{
      list: import('@/type/types').AiTraceRow[];
      total: number;
      page: number;
      pageSize: number;
    }>('/v1/admin/ai-traces', params, config),
  getTrace: (id: string, config?: { showError?: boolean }) =>
    http.get<import('@/type/types').AiTraceDetail>(
      `/v1/admin/ai-traces/${id}`,
      undefined,
      config,
    ),

  getMemoryUser: (userId: string) =>
    http.get<{
      userId: string;
      memories: import('@/type/types').AiMemoryRow[];
      summaries: import('@/type/types').AiMemorySummaryRow[];
    }>(`/v1/admin/ai-memory/users/${userId}`),
  getMemoryEvents: (id: string) =>
    http.get<{
      memory: {
        id: string;
        userId: string;
        kind: string;
        key: string;
      };
      events: import('@/type/types').AiMemoryEventRow[];
    }>(`/v1/admin/ai-memory/${id}/events`),
  getMemoryStats: (
    params?: {
      days?: number;
      from?: string;
      to?: string;
      groupBy?: 'day';
      topKeys?: number;
    },
    config?: { showError?: boolean },
  ) =>
    http.get<import('@/type/types').AiMemoryStats>(
      '/v1/admin/ai-memory/stats',
      params,
      config,
    ),
  restoreMemory: (id: string) =>
    http.patch(`/v1/admin/ai-memory/${id}/restore`),
  deleteMemory: (id: string) => http.delete(`/v1/admin/ai-memory/${id}`),
  deleteUserMemories: (userId: string) =>
    http.delete(`/v1/admin/ai-memory/users/${userId}`),
};

/**
 * AI 配置中心（注册表 + DB 覆盖 + 版本历史）。
 * 写接口的权限、边界和 confirm 校验都在后端，前端只按 schema 渲染控件与禁用态。
 */
export const aiConfigApi = {
  /** GET /v1/admin/ai-config — 当前值（含来源/版本/stale） */
  getValues: (group?: string) =>
    http.get<{ items: import('@/type/types').AiConfigEntry[] }>(
      '/v1/admin/ai-config',
      group ? { group } : undefined,
    ),
  /** GET /v1/admin/ai-config/schema — 类型/边界/权限/生效时机 */
  getSchema: () =>
    http.get<{ items: import('@/type/types').AiConfigSchemaItem[] }>(
      '/v1/admin/ai-config/schema',
    ),
  /** GET /v1/admin/ai-config/session-attributes/preview — 生效 schema + 抽取指令 */
  getSessionAttributePreview: () =>
    http.get<import('@/type/types').SessionAttributePreview>(
      '/v1/admin/ai-config/session-attributes/preview',
    ),
  /** GET /v1/admin/ai-config/memory-keys/preview — 长期记忆键 schema + 策略 + 抽取指令 */
  getMemoryKeyPreview: () =>
    http.get<import('@/type/types').MemoryKeyPreview>(
      '/v1/admin/ai-config/memory-keys/preview',
    ),
  /** GET /v1/admin/ai-config/:key/versions — 版本历史（倒序） */
  getVersions: (key: string, params?: { cursor?: number; pageSize?: number }) =>
    http.get<{
      list: import('@/type/types').AiConfigVersionRow[];
      nextCursor: number | null;
    }>(`/v1/admin/ai-config/${encodeURIComponent(key)}/versions`, params),
  /** PATCH /v1/admin/ai-config/:key — CAS 写入；版本不一致 409 */
  update: (
    key: string,
    data: {
      value: import('@/type/types').AiConfigValue;
      expectedVersion: number;
      reason?: string;
      confirm?: boolean;
    },
  ) =>
    http.patch<import('@/type/types').AiConfigWriteResult>(
      `/v1/admin/ai-config/${encodeURIComponent(key)}`,
      data,
    ),
  /** POST /v1/admin/ai-config/:key/rollback — 以历史版本创建新版本 */
  rollback: (
    key: string,
    data: {
      version: number;
      expectedVersion: number;
      reason?: string;
      confirm?: boolean;
    },
  ) =>
    http.post<import('@/type/types').AiConfigWriteResult>(
      `/v1/admin/ai-config/${encodeURIComponent(key)}/rollback`,
      data,
    ),
  /** POST /v1/admin/ai-config/:key/reset — 删除覆盖，回到 env/default */
  reset: (
    key: string,
    data: { expectedVersion: number; reason?: string; confirm?: boolean },
  ) =>
    http.post<import('@/type/types').AiConfigWriteResult>(
      `/v1/admin/ai-config/${encodeURIComponent(key)}/reset`,
      data,
    ),
};

/**
 * AI Quality / Security / Support / Insights
 */
export const aiQualityApi = {
  updateFeedback: (
    id: string,
    data: {
      reviewStatus?: 'PENDING' | 'REVIEWED' | 'IGNORED';
      resolution?: string;
      failureKind?: string;
      verdict?: 'correct' | 'incorrect';
      errorType?: string;
      note?: string;
      ownerAdminId?: string;
      linkedEvalCaseId?: string;
      /** 前端读到的版本；不一致说明别人先改了，服务端返回 409 */
      expectedVersion?: number;
      /** 已被他人认领时显式接手 */
      takeOver?: boolean;
    },
  ) => http.patch(`/v1/admin/ai-feedback/${id}`, data),

  /**
   * 把一条反馈沉淀为回归用例：服务端在同一事务里建用例、回写 linkedEvalCaseId，
   * 幂等（已存在则 created=false）。前端不再按题干反查用例。
   */
  createRegressionCase: (
    feedbackId: string,
    data: { datasetId: string; expected: string; expectedVersion?: number },
  ) =>
    http.post<{
      created: boolean;
      linkedEvalCaseId: string;
      datasetId: string;
      feedbackId: string;
    }>(`/v1/admin/ai-feedback/${feedbackId}/regression-case`, data),

  /** 批量排除：服务端逐条校验，返回成功 ids 与跳过原因，不再并发 PATCH。 */
  batchExcludeFeedback: (ids: string[]) =>
    http.patch<{
      succeeded: string[];
      skipped: Array<{ id: string; reason: string }>;
    }>('/v1/admin/ai-feedback/batch-exclude', { ids }),

  listDatasets: () =>
    http.get<import('@/type/types').EvalDataset[]>(
      '/v1/admin/ai-eval/datasets',
    ),
  createDataset: (data: {
    name: string;
    description?: string;
    inputSchema?: Record<string, any>;
    expectedOutputSchema?: Record<string, any>;
    metadata?: import('@/type/types').EvalDatasetMetadata;
  }) =>
    http.post<import('@/type/types').EvalDataset>(
      '/v1/admin/ai-eval/datasets',
      data,
    ),
  updateDataset: (
    id: string,
    data: {
      description?: string;
      inputSchema?: Record<string, any>;
      expectedOutputSchema?: Record<string, any>;
      metadata?: import('@/type/types').EvalDatasetMetadata;
    },
  ) =>
    http.patch<import('@/type/types').EvalDataset>(
      `/v1/admin/ai-eval/datasets/${id}`,
      data,
    ),
  updateDatasetMetadata: (
    id: string,
    data: import('@/type/types').EvalDatasetMetadata & { reason?: string },
  ) =>
    http.patch<import('@/type/types').EvalDataset>(
      `/v1/admin/ai-eval/datasets/${id}/metadata`,
      data,
    ),
  cloneDataset: (
    id: string,
    data: {
      name: string;
      description?: string;
      purpose?: string;
      owner?: string;
      metadata?: import('@/type/types').EvalDatasetMetadata;
    },
  ) =>
    http.post<import('@/type/types').EvalDataset>(
      `/v1/admin/ai-eval/datasets/${id}/clone`,
      data,
    ),
  deleteDataset: (id: string, params?: { reason?: string }) =>
    http.delete<import('@/type/types').EvalDataset>(
      `/v1/admin/ai-eval/datasets/${id}`,
      { params },
    ),
  getDataset: (
    id: string,
    params?: { page?: number; pageSize?: number; includeDeleted?: boolean },
  ) =>
    http.get<
      import('@/type/types').EvalDataset & {
        cases: import('@/type/types').EvalCase[];
        runs: import('@/type/types').EvalRun[];
        _count?: { cases: number; runs: number };
        casesTotal?: number;
        page?: number;
        pageSize?: number;
      }
    >(`/v1/admin/ai-eval/datasets/${id}`, params),
  addCases: (
    id: string,
    data: {
      cases: Array<
        Omit<import('@/type/types').EvalCaseInput, 'answer'> & {
          answer: string;
        }
      >;
    },
  ) =>
    http.post<{
      created?: number;
      skipped?: Array<{ question: string; reason: string }>;
    }>(`/v1/admin/ai-eval/datasets/${id}/cases`, data),
  importDatasetCases: (
    id: string,
    data: {
      cases: import('@/type/types').EvalCaseInput[];
    },
  ) =>
    http.post<import('@/type/types').EvalImportResult>(
      `/v1/admin/ai-eval/datasets/${id}/import`,
      data,
    ),
  precheckDatasetImport: (
    id: string,
    data: {
      rows: import('@/type/types').EvalCaseInput[];
      sourceFormat?: 'csv' | 'jsonl' | 'json' | 'paste';
      allowHoldoutLeak?: boolean;
    },
  ) =>
    http.post<import('@/type/types').EvalPrecheckResponse>(
      `/v1/admin/ai-eval/datasets/${id}/precheck`,
      data,
    ),
  getDatasetDraftDiff: (id: string) =>
    http.get<import('@/type/types').EvalDatasetDraftDiff>(
      `/v1/admin/ai-eval/datasets/${id}/draft-diff`,
    ),
  listDatasetVersions: (datasetId: string) =>
    http.get<import('@/type/types').EvalDatasetVersion[]>(
      `/v1/admin/ai-eval/config/datasets/${datasetId}/versions`,
    ),
  getActiveDatasetVersion: (datasetId: string) =>
    http.get<import('@/type/types').EvalDatasetVersion>(
      `/v1/admin/ai-eval/config/datasets/${datasetId}/versions/active`,
    ),
  publishDatasetVersion: (datasetId: string, data: { reason: string }) =>
    http.post<import('@/type/types').EvalDatasetPublishResult>(
      `/v1/admin/ai-eval/config/datasets/${datasetId}/versions/publish`,
      data,
    ),
  activateDatasetVersion: (
    datasetId: string,
    versionId: string,
    data?: { reason?: string },
  ) =>
    http.post<import('@/type/types').EvalDataset>(
      `/v1/admin/ai-eval/config/datasets/${datasetId}/versions/${versionId}/activate`,
      data ?? {},
    ),
  getDatasetVersionChanges: (datasetId: string, versionId: string) =>
    http.get<import('@/type/types').EvalDatasetVersionChanges>(
      `/v1/admin/ai-eval/config/datasets/${datasetId}/versions/${versionId}/changes`,
    ),
  readDatasetVersionCases: (
    datasetId: string,
    versionId: string,
    params?: { page?: number; pageSize?: number },
  ) =>
    http.get<
      | Array<Record<string, any>>
      | {
          cases: Array<Record<string, any>>;
          total?: number;
          page?: number;
          pageSize?: number;
        }
    >(
      `/v1/admin/ai-eval/config/datasets/${datasetId}/versions/${versionId}/cases`,
      params,
    ),
  updateCase: (
    id: string,
    caseId: string,
    data: {
      question?: string;
      answer?: string;
      expect?: Record<string, any>;
      expected?: string | Record<string, any>;
      expectedAnswer?: string | null;
      requiredFacts?: unknown;
      metadata?: Record<string, any>;
      tags?: string[];
      /** 前端读到的用例版本；不一致服务端返回 409 */
      expectedCaseVersion?: number;
      /** 审计原因 */
      reason?: string;
    },
  ) => http.patch(`/v1/admin/ai-eval/datasets/${id}/cases/${caseId}`, data),
  deleteCase: (id: string, caseId: string, params?: { reason?: string }) =>
    http.delete(
      `/v1/admin/ai-eval/datasets/${id}/cases/${caseId}`,
      params ? { params } : undefined,
    ),
  restoreCase: (id: string, caseId: string, params?: { reason?: string }) =>
    http.post(
      `/v1/admin/ai-eval/datasets/${id}/cases/${caseId}/restore`,
      {},
      params ? { params } : undefined,
    ),
  listCaseVersions: (
    datasetId: string,
    caseId: string,
    params?: { page?: number; pageSize?: number },
  ) =>
    http.get<import('@/type/types').EvalCaseVersionsResponse>(
      `/v1/admin/ai-eval/datasets/${datasetId}/cases/${caseId}/versions`,
      params,
    ),

  // ===== 评测配置面（evaluator / rule / assignment） =====
  listEvaluators: () =>
    http.get<import('@/type/types').EvalEvaluator[]>(
      '/v1/admin/ai-eval/config/evaluators',
    ),
  listEvaluatorVersions: (evaluatorId: string) =>
    http.get<import('@/type/types').EvalEvaluatorVersion[]>(
      `/v1/admin/ai-eval/config/evaluators/${evaluatorId}/versions`,
    ),
  createEvaluator: (data: {
    key: string;
    name: string;
    description?: string;
    promptTemplate: string;
    model: string;
    vendor: string;
    modelParams?: Record<string, any>;
    outputDefinition?: Record<string, any>;
    variableMapping?: Record<string, any>;
  }) =>
    http.post<import('@/type/types').EvalEvaluator>(
      '/v1/admin/ai-eval/config/evaluators',
      data,
    ),
  createEvaluatorVersion: (
    evaluatorId: string,
    data: {
      promptTemplate: string;
      model: string;
      vendor: string;
      modelParams?: Record<string, any>;
      outputDefinition?: Record<string, any>;
      variableMapping?: Record<string, any>;
      reason?: string;
      /** 前端读到的激活版本号；不一致服务端返回 409 */
      expectedVersion?: number;
      /** 内容指纹相同时显式强制新建 */
      force?: boolean;
    },
  ) =>
    http.post<
      import('@/type/types').EvalEvaluatorVersion & { created?: boolean }
    >(`/v1/admin/ai-eval/config/evaluators/${evaluatorId}/versions`, data),
  activateEvaluatorVersion: (
    evaluatorId: string,
    versionId: string,
    data?: { expectedVersion?: number; reason?: string },
  ) =>
    http.post<import('@/type/types').EvalEvaluator>(
      `/v1/admin/ai-eval/config/evaluators/${evaluatorId}/versions/${versionId}/activate`,
      data ?? {},
    ),
  deactivateEvaluator: (
    evaluatorId: string,
    data?: { expectedVersion?: number; reason?: string },
  ) =>
    http.post<import('@/type/types').EvalEvaluator>(
      `/v1/admin/ai-eval/config/evaluators/${evaluatorId}/deactivate`,
      data ?? {},
    ),
  deleteEvaluatorVersion: (versionId: string, params?: { reason?: string }) =>
    http.delete(
      `/v1/admin/ai-eval/config/versions/${versionId}`,
      params ? { params } : undefined,
    ),
  restoreEvaluatorVersion: (versionId: string, params?: { reason?: string }) =>
    http.post(
      `/v1/admin/ai-eval/config/versions/${versionId}/restore`,
      {},
      params ? { params } : undefined,
    ),

  listRules: () =>
    http.get<import('@/type/types').EvalRule[]>(
      '/v1/admin/ai-eval/config/rules',
    ),
  appendRuleVersion: (data: {
    ruleKey: string;
    name: string;
    targetObject: 'EXTERNAL_RUN' | 'INTERNAL_RUN' | 'DATASET_ITEM';
    filter?: Record<string, any>;
    sampling?: number;
    delayMs?: number;
    expectedVersion?: number;
    reason?: string;
  }) =>
    http.post<import('@/type/types').EvalRule>(
      '/v1/admin/ai-eval/config/rules',
      data,
    ),
  assignRuleEvaluator: (
    ruleId: string,
    data: {
      evaluatorVersionId: string;
      expectedVersion?: number;
      reason?: string;
    },
  ) =>
    http.post<import('@/type/types').EvalRuleAssignment>(
      `/v1/admin/ai-eval/config/rules/${ruleId}/assignments`,
      data,
    ),
  disableRuleAssignment: (
    assignmentId: string,
    params?: { expectedVersion?: number; reason?: string },
  ) =>
    http.delete(
      `/v1/admin/ai-eval/config/assignments/${assignmentId}`,
      params ? { params } : undefined,
    ),
  startRun: (
    id: string,
    data?: { mode?: 'STORED' | 'LIVE'; baselineRunId?: string },
  ) =>
    http.post<import('@/type/types').EvalRun>(
      `/v1/admin/ai-eval/datasets/${id}/runs`,
      data ?? {},
    ),
  getRun: (id: string, params?: { page?: number; pageSize?: number }) =>
    http.get<import('@/type/types').EvalRun>(
      `/v1/admin/ai-eval/runs/${id}`,
      params,
    ),
  kbRegressionStatus: () =>
    http.get<import('@/type/types').KbRegressionStatus>(
      '/v1/admin/ai-eval/kb-regression/status',
    ),
  kbRegressionTrigger: () =>
    http.get<import('@/type/types').KbRegressionTriggerSummary>(
      '/v1/admin/ai-eval/kb-regression/trigger',
    ),
  triggerKbRegression: () =>
    http.post<import('@/type/types').KbRegressionTriggerResult>(
      '/v1/admin/ai-eval/kb-regression/trigger',
      {},
    ),
  getRunEvidence: (id: string) =>
    http.get<import('@/type/types').RunEvidence>(
      `/v1/admin/ai-eval/runs/${id}/evidence`,
    ),
  getRunDiff: (id: string, baselineRunId?: string) =>
    http.get<import('@/type/types').EvalRunDiff>(
      `/v1/admin/ai-eval/runs/${id}/diff`,
      baselineRunId ? { baselineRunId } : undefined,
    ),
  getCaseHistory: (id: string, caseId: string) =>
    http.get<import('@/type/types').EvalCaseHistory>(
      `/v1/admin/ai-eval/runs/${id}/history`,
      { caseId },
    ),
  getRunCalibration: (id: string) =>
    http.get<import('@/type/types').RunCalibration>(
      `/v1/admin/ai-eval/runs/${id}/calibration`,
    ),
  cancelRun: (id: string) =>
    http.post<import('@/type/types').EvalRun>(
      `/v1/admin/ai-eval/runs/${id}/cancel`,
    ),
  getReleaseGateMode: () =>
    http.get<import('@/type/types').ReleaseGateModeResponse>(
      '/v1/admin/ai-eval/release-gate-mode',
    ),
  setReleaseGateMode: (mode: import('@/type/types').ReleaseGateMode) =>
    http.put<{
      mode: import('@/type/types').ReleaseGateMode;
      previousMode: import('@/type/types').ReleaseGateMode;
    }>('/v1/admin/ai-eval/release-gate-mode', { mode }),

  ragSearch: (data: {
    query: string;
    domain?: string;
    topK?: number;
    debug?: boolean;
  }) => http.post('/v1/admin/rag/documents/search', data),
  ragJudge: (data: { question: string; answer: string; sources: any[] }) =>
    http.post('/v1/admin/rag/documents/judge', data),

  securityEvents: (params: {
    type?: string;
    from?: string;
    to?: string;
    page?: number;
    pageSize?: number;
  }) =>
    http.get<{
      list: import('@/type/types').AiSecurityEventRow[];
      total: number;
      page: number;
      pageSize: number;
    }>('/v1/admin/ai-security/events', params),
  securityTriage: (id: string, data: { status?: string; note?: string }) =>
    http.patch(`/v1/admin/ai-security/events/${id}`, data),

  securitySummary: (params?: { type?: string; from?: string; to?: string }) =>
    http.get<import('@/type/types').AiSecuritySummary>(
      '/v1/admin/ai-security/summary',
      params,
    ),

  slaThreshold: () =>
    http.get<{ thresholdMinutes: number }>('/v1/admin/chat/sla/threshold'),

  slaQueue: () =>
    http.get<{
      thresholdMinutes: number;
      items: Array<{
        conversationId: string;
        transferredAt: string | null;
        transferReason: string | null;
        lastMessage: string | null;
        lastMessageAt: string | null;
        waitingSeconds: number;
        breached: boolean;
      }>;
    }>('/v1/admin/chat/sla/queue'),

  slaHistory: (hours = 24) =>
    http.get<{
      windowHours: number;
      thresholdMinutes: number;
      latest: import('@/type/types').SupportSlaSnapshotRow | null;
      snapshots: import('@/type/types').SupportSlaSnapshotRow[];
    }>('/v1/admin/chat/sla', { hours }),

  insightsOverview: (params?: { from?: string; to?: string }) =>
    http.get<import('@/type/types').AiInsightsOverview>(
      '/v1/admin/ai-insights/overview',
      params,
    ),
};

export const aiContextApi = {
  inspect: (conversationId: string) =>
    http.get<import('@/type/types').ConversationDebugSnapshot>(
      `/v1/admin/ai-context/${conversationId}`,
    ),
};
