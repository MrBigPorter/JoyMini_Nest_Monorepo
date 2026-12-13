'use client';

import { useEffect, useState } from 'react';
import { StatusBadge } from './StatusBadge';
import { formatTime, getInitials } from '@/lib/format-utils';
import { useTranslation } from '@/hooks/useTranslation';
import type { ChatConversation } from '@/type/types';
import {
  describeHandoff,
  formatCountdown,
  handoffLabel,
} from './handoff-display';
import { describeWait } from './sla-display';

export function ConversationItem({
  conv,
  isActive,
  unreadCount = 0,
  slaThresholdMinutes,
  onClickAction,
}: {
  conv: ChatConversation;
  isActive: boolean;
  unreadCount?: number;
  /** 转人工 SLA 阈值（分钟）；null/未加载时只显示等待时长，不判断超时 */
  slaThresholdMinutes?: number | null;
  onClickAction: () => void;
}) {
  const { t } = useTranslation();
  const [now, setNow] = useState(Date.now());
  // 待接入会话也要每秒刷新：等待时长与 SLA 标识必须实时推进。
  const isWaitingConv =
    conv.status !== 2 &&
    (conv.handoffState === 'WAITING_HUMAN' ||
      conv.handlerId === 'awaiting_human');
  const ticking = conv.autoReturnAt != null || isWaitingConv;
  useEffect(() => {
    if (!ticking) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  const handoff = describeHandoff(conv, now);
  const wait =
    handoff.tone === 'waiting'
      ? describeWait(conv, slaThresholdMinutes ?? null, now)
      : null;
  const countdown = formatCountdown(handoff.countdownSeconds);
  const label = handoffLabel(handoff, t);
  const user = conv.members.find((m) => m.role !== 'OWNER') ?? conv.members[0];
  const displayName =
    user?.nickname ?? conv.name ?? t('customerService.unknownUser');

  return (
    <button
      onClick={onClickAction}
      className={`w-full text-left p-3 rounded-xl transition-all ${
        isActive
          ? 'bg-teal-50 dark:bg-teal-500/15 border border-teal-200 dark:border-teal-500/30'
          : 'hover:bg-gray-50 dark:hover:bg-white/5 border border-transparent'
      }`}
    >
      <div className="flex items-start gap-3">
        {/* 头像 + 未读角标 */}
        <div className="relative flex-shrink-0">
          <div className="w-9 h-9 rounded-full bg-gradient-to-br from-teal-400 to-teal-600 flex items-center justify-center text-white text-sm font-semibold">
            {user?.avatar ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={user.avatar}
                alt={displayName}
                className="w-full h-full rounded-full object-cover"
              />
            ) : (
              getInitials(displayName)
            )}
          </div>
          {unreadCount > 0 && (
            <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-red-500 text-white text-[10px] font-bold flex items-center justify-center leading-none">
              {unreadCount > 99 ? '99+' : unreadCount}
            </span>
          )}
        </div>
        {/* 内容 */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-1 mb-0.5">
            <span
              className={`text-sm font-medium truncate ${unreadCount > 0 ? 'text-gray-900 dark:text-white font-semibold' : 'text-gray-900 dark:text-white'}`}
            >
              {displayName}
            </span>
            <span className="text-xs text-gray-400 flex-shrink-0">
              {formatTime(conv.lastMsgTime)}
            </span>
          </div>
          <p
            className={`text-xs truncate ${unreadCount > 0 ? 'text-gray-700 dark:text-gray-200 font-medium' : 'text-gray-500 dark:text-gray-400'}`}
          >
            {conv.lastMsgContent ?? t('customerService.noMessages')}
          </p>
          <div className="mt-1 flex items-center gap-2">
            <StatusBadge status={conv.status} />
            {conv.trafficSource ? (
              <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-purple-50 text-purple-600 dark:bg-purple-500/10 dark:text-purple-300">
                SIM
              </span>
            ) : null}
            {handoff.tone !== 'ai' && handoff.tone !== 'closed' && (
              <span
                className={`text-[10px] px-1.5 py-0.5 rounded-full ${
                  handoff.tone === 'waiting'
                    ? 'bg-amber-50 text-amber-600 dark:bg-amber-500/10 dark:text-amber-400'
                    : 'bg-purple-50 text-purple-600 dark:bg-purple-500/10 dark:text-purple-300'
                }`}
              >
                {label}
                {countdown ? ` · ${countdown}` : ''}
              </span>
            )}
            {wait ? (
              <span
                className={`text-[10px] px-1.5 py-0.5 rounded-full ${
                  wait.breached === true
                    ? 'bg-red-50 text-red-600 dark:bg-red-500/10 dark:text-red-400'
                    : 'bg-gray-100 text-gray-500 dark:bg-white/5 dark:text-gray-400'
                }`}
              >
                {t('customerService.waitingFor', { time: wait.text })}
                {wait.breached === true
                  ? ` · ${t('customerService.slaBreached')}`
                  : ''}
              </span>
            ) : null}
          </div>
        </div>
      </div>
    </button>
  );
}
