'use client';

import React from 'react';
import { AlertCircle, MessageSquare, Search, RefreshCw } from 'lucide-react';
import type { ChatConversation } from '@/type/types';
import { useTranslation } from '@/hooks/useTranslation';
import { ConversationItem } from './index';

interface ConversationListProps {
  conversations: ChatConversation[];
  selectedConv: ChatConversation | null;
  loading: boolean;
  /** 列表请求失败；失败时显示失败面板，不能伪装成「暂无会话」。 */
  error?: Error | null;
  total: number;
  page: number;
  keyword: string;
  statusFilter: number | undefined;
  queueFilter: 'awaiting' | 'callback' | undefined;
  lastSeenSeqId: Record<string, number>;
  onKeywordChangeAction: (keyword: string) => void;
  onStatusFilterChangeAction: (status: number | undefined) => void;
  onQueueFilterChangeAction: (
    queue: 'awaiting' | 'callback' | undefined,
  ) => void;
  onPageChangeAction: (page: number) => void;
  onSelectConversationAction: (conv: ChatConversation) => void;
  onRefreshAction: () => void;
  /** 失败面板里的重试按钮；缺省时退回 onRefreshAction。 */
  onRetryAction?: () => void;
  /** 转人工 SLA 阈值（分钟）；null/未加载时只显示等待时长 */
  slaThresholdMinutes?: number | null;
}

export function ConversationList({
  conversations,
  selectedConv,
  loading,
  error,
  total,
  page,
  keyword,
  statusFilter,
  queueFilter,
  lastSeenSeqId,
  onKeywordChangeAction,
  onStatusFilterChangeAction,
  onQueueFilterChangeAction,
  onPageChangeAction,
  onSelectConversationAction,
  onRefreshAction,
  onRetryAction,
  slaThresholdMinutes,
}: ConversationListProps) {
  const { t } = useTranslation();
  return (
    <div className="w-80 flex-shrink-0 flex flex-col rounded-2xl border border-gray-100 dark:border-white/10 bg-white dark:bg-gray-900 overflow-hidden">
      {/* 搜索 + 过滤 */}
      <div className="p-3 border-b border-gray-100 dark:border-white/10 space-y-2">
        <div className="relative">
          <Search
            size={14}
            className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400"
          />
          <input
            type="text"
            placeholder={t('customerService.searchPlaceholder')}
            value={keyword}
            onChange={(e) => {
              onKeywordChangeAction(e.target.value);
              onPageChangeAction(1);
            }}
            className="w-full pl-8 pr-3 py-2 text-sm rounded-xl bg-gray-50 dark:bg-white/5 border border-gray-100 dark:border-white/10 text-gray-900 dark:text-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-teal-500/50"
          />
        </div>
        {/* 待接入队列 */}
        <div className="flex gap-1.5">
          {[
            { label: t('customerService.queueAll'), value: undefined },
            {
              label: t('customerService.queueAwaiting'),
              value: 'awaiting' as const,
            },
            {
              label: t('customerService.queueCallback'),
              value: 'callback' as const,
            },
          ].map((opt) => (
            <button
              key={String(opt.value)}
              onClick={() => onQueueFilterChangeAction(opt.value)}
              className={`flex-1 text-xs py-1.5 rounded-lg transition-colors ${
                queueFilter === opt.value
                  ? 'bg-amber-500 text-white'
                  : 'bg-gray-100 dark:bg-white/5 text-gray-500 dark:text-gray-400 hover:bg-gray-200 dark:hover:bg-white/10'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
        {/* 状态标签 */}
        <div className="flex gap-1.5">
          {[
            { label: t('customerService.filterAll'), value: undefined },
            { label: t('customerService.filterActive'), value: 1 },
            { label: t('customerService.filterClosed'), value: 2 },
          ].map((opt) => (
            <button
              key={String(opt.value)}
              onClick={() => {
                onStatusFilterChangeAction(opt.value);
                onPageChangeAction(1);
              }}
              className={`flex-1 text-xs py-1.5 rounded-lg transition-colors ${
                statusFilter === opt.value
                  ? 'bg-teal-500 text-white'
                  : 'bg-gray-100 dark:bg-white/5 text-gray-500 dark:text-gray-400 hover:bg-gray-200 dark:hover:bg-white/10'
              }`}
            >
              {opt.label}
            </button>
          ))}
          <button
            onClick={onRefreshAction}
            disabled={loading}
            className="p-1.5 rounded-lg bg-gray-100 dark:bg-white/5 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 transition-colors"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {/* 列表 */}
      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {error && conversations.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-4 py-10 text-center text-red-500">
            <AlertCircle size={24} />
            <p className="text-sm font-medium">
              {t('customerService.listLoadFailed')}
            </p>
            {error.message && (
              <p className="max-w-full truncate text-[11px] text-red-400">
                {error.message}
              </p>
            )}
            <button
              onClick={onRetryAction ?? onRefreshAction}
              className="mt-1 rounded-lg border border-red-200 px-3 py-1 text-xs text-red-600 transition-colors hover:bg-red-50 dark:border-red-900/50 dark:hover:bg-red-950/30"
            >
              {t('customerService.retry')}
            </button>
          </div>
        ) : loading && conversations.length === 0 ? (
          <div className="flex justify-center py-8 text-gray-400 text-sm">
            {t('customerService.loading')}
          </div>
        ) : !loading && conversations.length === 0 ? (
          <div className="flex flex-col items-center py-12 text-gray-400">
            <MessageSquare size={28} className="mb-2 opacity-40" />
            <p className="text-sm">{t('customerService.noConversations')}</p>
          </div>
        ) : null}
        {conversations.map((conv) => {
          const unread = Math.max(
            0,
            conv.lastMsgSeqId - (lastSeenSeqId[conv.id] ?? conv.lastMsgSeqId),
          );
          return (
            <ConversationItem
              key={conv.id}
              conv={conv}
              isActive={selectedConv?.id === conv.id}
              unreadCount={unread}
              slaThresholdMinutes={slaThresholdMinutes}
              onClickAction={() => onSelectConversationAction(conv)}
            />
          );
        })}
      </div>

      {/* 分页 */}
      {total > 30 && (
        <div className="flex items-center justify-between px-3 py-2 border-t border-gray-100 dark:border-white/10">
          <button
            disabled={page <= 1}
            onClick={() => onPageChangeAction(page - 1)}
            className="text-xs px-2 py-1 rounded-lg bg-gray-100 dark:bg-white/5 disabled:opacity-40 hover:bg-gray-200 dark:hover:bg-white/10 transition-colors"
          >
            {t('customerService.prev')}
          </button>
          <span className="text-xs text-gray-400">
            {(page - 1) * 30 + 1}–{Math.min(page * 30, total)} / {total}
          </span>
          <button
            disabled={page * 30 >= total}
            onClick={() => onPageChangeAction(page + 1)}
            className="text-xs px-2 py-1 rounded-lg bg-gray-100 dark:bg-white/5 disabled:opacity-40 hover:bg-gray-200 dark:hover:bg-white/10 transition-colors"
          >
            {t('customerService.next')}
          </button>
        </div>
      )}
    </div>
  );
}
