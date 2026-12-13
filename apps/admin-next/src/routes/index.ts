import React from 'react';
import {
  LayoutDashboard,
  ShoppingBag,
  Ticket,
  CreditCard,
  Users,
  Package,
  Bell,
  Shield,
  FileText,
  PieChart,
  Headphones,
  UserCheck,
  MapPin,
  LayoutGrid,
  Image,
  Tag,
  UsersRound,
  Wallet,
  KeyRound,
  Zap,
  MessageSquare,
  Megaphone,
  LogIn,
  SlidersHorizontal,
  Sparkles,
  Activity,
  BrainCircuit,
  ListChecks,
  Gauge,
  ServerCog,
  Workflow,
  Coins,
  Brain,
  ClipboardCheck,
  ShieldAlert,
  Headset,
  BarChart3,
  Braces,
  GitBranch,
  ScrollText,
} from 'lucide-react';

export type RouteGroup =
  | 'Overview'
  | 'Users'
  | 'Catalog'
  | 'Commerce'
  | 'Marketing'
  | 'Customer Service'
  | '质量工作台 · 从这里开始'
  | '质量工作台 · 每天'
  | '质量工作台 · 每次发版'
  | '质量工作台 · 知识维护'
  | '质量工作台 · 故障排查'
  | 'Analytics'
  | 'System';

export interface RouteConfig {
  path: string;
  name: string;
  icon: React.ComponentType<{ size?: number; className?: string }>;
  group: RouteGroup;
  /**
   * 页面标题下的一行中文说明（什么时候来、能做什么）。
   * 唯一真源：页面通过 PageHeader 按 pathname 读取，不在页面里手写。
   */
  description?: string;
  hidden?: boolean;
  /** 这些角色看不到该路由；未加载角色时按隐藏处理，避免闪烁。 */
  hiddenForRoles?: readonly string[];
}

/**
 * 工程组的后端读接口当前只允许 SUPER_ADMIN / ADMIN（VIEWER、EDITOR 调用会 403）。
 * 导航可见性必须与接口一致：整组对这两个角色隐藏，而不是逐页猜测。
 * 若后续开放某个工程页，先给对应接口加角色 + 测试，再把该角色从这里移除。
 */
const ENGINEERING_HIDDEN_ROLES = ['VIEWER', 'EDITOR'] as const;

export const routes: RouteConfig[] = [
  // Overview
  { path: '/', name: 'dashboard', icon: LayoutDashboard, group: 'Overview' },

  // Users
  { path: '/users', name: 'users', icon: Users, group: 'Users' },
  { path: '/kyc', name: 'kyc', icon: UserCheck, group: 'Users' },
  { path: '/address', name: 'address', icon: MapPin, group: 'Users' },

  // Catalog
  { path: '/products', name: 'products', icon: ShoppingBag, group: 'Catalog' },
  { path: '/categories', name: 'categories', icon: Tag, group: 'Catalog' },
  { path: '/banners', name: 'banners', icon: Image, group: 'Catalog' },
  {
    path: '/act-sections',
    name: 'actSection',
    icon: LayoutGrid,
    group: 'Catalog',
  },

  // Commerce
  {
    path: '/orders',
    name: 'orderManagement',
    icon: Package,
    group: 'Commerce',
  },
  {
    path: '/groups',
    name: 'groupManagement',
    icon: UsersRound,
    group: 'Commerce',
  },

  // Marketing
  { path: '/marketing', name: 'marketing', icon: Ticket, group: 'Marketing' },
  { path: '/ads', name: 'adManagement', icon: Megaphone, group: 'Marketing' },
  {
    path: '/flash-sale',
    name: 'flashSaleMgmt',
    icon: Zap,
    group: 'Marketing',
  },
  {
    path: '/lucky-draw',
    name: 'luckyDrawMgmt',
    icon: Sparkles,
    group: 'Marketing',
  },
  {
    path: '/notifications',
    name: 'pushManagement',
    icon: Bell,
    group: 'Marketing',
  },

  // Customer Service
  {
    path: '/customer-service',
    name: 'im',
    icon: MessageSquare,
    group: 'Customer Service',
  },
  {
    path: '/support-channels',
    name: 'supportChannelMgmt',
    icon: Headphones,
    group: 'Customer Service',
  },

  {
    path: '/ai-feedback',
    name: 'aiFeedback',
    icon: ListChecks,
    group: 'Customer Service',
    hidden: true,
  },

  // AI 质量工作台 · 从这里开始
  {
    path: '/ai-ops',
    name: 'aiOpsOverview',
    hiddenForRoles: ['EDITOR'],
    icon: Gauge,
    group: '质量工作台 · 从这里开始',
    description: '先来这里：三条节奏的入口，今天有问题就从卡点进去。',
  },

  // AI 质量工作台 · 每天
  {
    path: '/ai-ops/quality',
    name: 'aiOpsQuality',
    hiddenForRoles: ['EDITOR'],
    icon: ClipboardCheck,
    group: '质量工作台 · 每天',
    description: '线上答错的反馈在这里分诊：判对错、加入回归或排除。',
  },
  {
    path: '/ai-ops/support',
    name: 'aiOpsSupport',
    hiddenForRoles: ['EDITOR'],
    icon: Headset,
    group: '质量工作台 · 每天',
    description: '看转人工队列与等待超时，及时接住用户。',
  },
  {
    path: '/ai-ops/insights',
    name: 'aiOpsInsights',
    hiddenForRoles: ['EDITOR'],
    icon: BarChart3,
    group: '质量工作台 · 每天',
    description: '看运营指标，以及今天对比昨天同一时段的变化。',
  },

  // AI 质量工作台 · 每次发版
  {
    path: '/ai-ops/eval',
    name: 'aiOpsEval',
    hiddenForRoles: ['EDITOR'],
    icon: ClipboardCheck,
    group: '质量工作台 · 每次发版',
    description: '改完代码或提示词后跑固定题集，和基线比分数，出发布证据。',
  },
  {
    path: '/ai-ops/knowledge-quality',
    name: 'aiOpsKnowledgeQuality',
    hiddenForRoles: ['EDITOR'],
    icon: FileText,
    group: '质量工作台 · 每次发版',
    description: '文档更新后看解析质量，测检索能不能问到。',
  },
  {
    path: '/ai-ops/annotations',
    name: 'aiOpsAnnotations',
    icon: ListChecks,
    group: '质量工作台 · 每次发版',
    hiddenForRoles: ENGINEERING_HIDDEN_ROLES,
    description: '人工标注一批会话，用来校准判官准不准。',
  },
  {
    path: '/ai-ops/reports',
    name: 'aiOpsReports',
    icon: ClipboardCheck,
    group: '质量工作台 · 每次发版',
    hiddenForRoles: ENGINEERING_HIDDEN_ROLES,
    description: '看历次评测趋势和发布门禁状态。',
  },

  // AI 质量工作台 · 知识维护
  {
    path: '/knowledge',
    name: 'knowledgeBase',
    icon: FileText,
    group: '质量工作台 · 知识维护',
    description: '上传和维护知识文档；重建索引、进审核页修订正文。',
  },
  {
    path: '/knowledge/candidates',
    name: 'kbCandidates',
    icon: ClipboardCheck,
    group: '质量工作台 · 知识维护',
    description: '审核知识候选，批准后才进入当前版本。',
  },
  {
    path: '/ai-prompt',
    name: 'aiPrompt',
    icon: Sparkles,
    group: '质量工作台 · 知识维护',
    description: '维护系统提示词版本，改完要重新评测。',
  },
  {
    path: '/intent-examples',
    name: 'intentExamples',
    icon: BrainCircuit,
    group: '质量工作台 · 知识维护',
    description: '维护意图例句与阈值，纠正分错类的问题。',
  },

  // AI 质量工作台 · 故障排查
  {
    path: '/ai-ops/runtime',
    name: 'aiOpsRuntime',
    icon: ServerCog,
    group: '质量工作台 · 故障排查',
    hiddenForRoles: ENGINEERING_HIDDEN_ROLES,
    description: '服务异常时看运行状态、队列与死信。',
  },
  {
    // 配置中心读权限对所有角色开放；写按钮按 minRole 禁用，VIEWER/EDITOR 也能
    // 看到「现在实际生效的是什么」，避免只能从 env 猜。因此不加入工程页隐藏列表。
    path: '/ai-ops/config',
    name: 'aiOpsConfig',
    icon: SlidersHorizontal,
    group: '质量工作台 · 故障排查',
    description: '确认当前实际生效的开关与参数。',
  },
  {
    path: '/ai-ops/flows',
    name: 'aiOpsFlows',
    icon: Workflow,
    group: '质量工作台 · 故障排查',
    hiddenForRoles: ENGINEERING_HIDDEN_ROLES,
    description: '看意图路由与流程版本是否按预期走。',
  },
  {
    path: '/ai-ops/usage',
    name: 'aiOpsUsage',
    icon: Coins,
    group: '质量工作台 · 故障排查',
    hiddenForRoles: ENGINEERING_HIDDEN_ROLES,
    description: '看 Token 用量与成本，定位异常增长。',
  },
  {
    path: '/ai-ops/memory',
    name: 'aiOpsMemory',
    icon: Brain,
    group: '质量工作台 · 故障排查',
    hiddenForRoles: ENGINEERING_HIDDEN_ROLES,
    description: '看客户记忆是否命中、是否串会话。',
  },
  {
    path: '/ai-ops/security',
    name: 'aiOpsSecurity',
    icon: ShieldAlert,
    group: '质量工作台 · 故障排查',
    hiddenForRoles: ENGINEERING_HIDDEN_ROLES,
    description: '看注入与安全事件的拦截与命中。',
  },
  {
    path: '/ai-ops/audit',
    name: 'aiOpsAudit',
    icon: ScrollText,
    group: '质量工作台 · 故障排查',
    hiddenForRoles: ENGINEERING_HIDDEN_ROLES,
    description: '查操作审计，复盘谁在什么时候改了什么。',
  },
  {
    path: '/ai-ops/context',
    name: 'aiOpsContext',
    icon: Braces,
    group: '质量工作台 · 故障排查',
    hiddenForRoles: ENGINEERING_HIDDEN_ROLES,
    description: '看上下文预算与实际用量，排查被截断。',
  },
  {
    path: '/ai-ops/traces',
    name: 'aiOpsTraces',
    icon: GitBranch,
    group: '质量工作台 · 故障排查',
    hiddenForRoles: ENGINEERING_HIDDEN_ROLES,
    description: '按单条对话追查节点、工具与耗时。',
  },
  {
    path: '/ai-ops/analysis',
    name: 'aiOpsAnalysis',
    icon: BarChart3,
    group: '质量工作台 · 故障排查',
    hiddenForRoles: ENGINEERING_HIDDEN_ROLES,
    description: '看失败问题聚类，决定补知识还是补回归。',
  },

  // Analytics
  {
    path: '/analytics',
    name: 'analyticsMgmt',
    icon: PieChart,
    group: 'Analytics',
  },
  {
    path: '/operation-logs',
    name: 'operationLogMgmt',
    icon: FileText,
    group: 'Analytics',
  },
  {
    path: '/login-logs',
    name: 'loginLogMgmt',
    icon: LogIn,
    group: 'Analytics',
  },

  // System
  {
    path: '/monitor',
    name: 'monitor',
    icon: Activity,
    group: 'System',
  },
  { path: '/finance', name: 'finance', icon: Wallet, group: 'System' },
  {
    path: '/payment-channels',
    name: 'paymentChannels',
    icon: CreditCard,
    group: 'System',
  },
  { path: '/admin-users', name: 'admin', icon: Shield, group: 'System' },
  { path: '/roles', name: 'roles', icon: KeyRound, group: 'System' },
  {
    path: '/settings',
    name: 'settings',
    icon: SlidersHorizontal,
    group: 'System',
  },

  // Hidden (for metadata matching only)
  {
    path: '/finance/detail',
    name: 'finance_page',
    icon: Wallet,
    group: 'System',
    hidden: true,
  },
];

/**
 * 按角色过滤导航。
 *
 * - `hidden` 永远不显示；
 * - 角色未知（尚未拉取 /me）时，隐藏 `hiddenForRoles` 路由，避免先闪一下再消失；
 * - 角色比较统一大写，兼容历史上的小写 role。
 */
export function getVisibleRoutes(role?: string | null): RouteConfig[] {
  const current = String(role ?? '').toUpperCase();
  return routes.filter((route) => {
    if (route.hidden) return false;
    if (!route.hiddenForRoles?.length) return true;
    if (!current) return false;
    return !route.hiddenForRoles.includes(current);
  });
}

/** 按 pathname 读取路由条目；忽略末尾斜杠。 */
export function getRouteByPath(pathname: string): RouteConfig | undefined {
  const normalized =
    pathname.length > 1 && pathname.endsWith('/')
      ? pathname.slice(0, -1)
      : pathname;
  return routes.find((route) => route.path === normalized);
}

/**
 * 页面说明的唯一读取入口：PageHeader 未显式传 description 时按当前
 * pathname 取；页面不再各自手写一行说明。
 */
export function getRouteDescription(pathname: string): string | undefined {
  return getRouteByPath(pathname)?.description;
}
