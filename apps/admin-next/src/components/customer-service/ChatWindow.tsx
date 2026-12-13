'use client';

import React, { useState, useRef, useEffect, useCallback } from 'react';
import { useRequest } from 'ahooks';
import {
  MessageSquare,
  Send,
  X,
  RefreshCw,
  ChevronUp,
  Image as ImageIcon,
  Paperclip,
  Zap,
  RotateCcw,
} from 'lucide-react';
import { aiOpsApi, chatApi } from '@/api';
import { useToastStore } from '@/store/useToastStore';
import { mergeChatMessages } from '@/lib/chat-message-merge';
import type { ChatConversation, ChatMessage } from '@/type/types';
import { ModalManager } from '@repo/ui';
import { useTranslation } from '@/hooks/useTranslation';
import { MessageBubble, QuickRepliesPanel } from './index';
import {
  describeHandoff,
  formatCountdown,
  handoffLabel,
} from './handoff-display';

interface ChatWindowProps {
  conversation: ChatConversation;
  onMessageSentAction: () => void;
  registerOnNewMessageAction?: (fn: (msg: ChatMessage) => void) => void;
  registerOnRecalledAction?: (
    fn: (d: { conversationId: string; messageId: string }) => void,
  ) => void;
}

/** 从业务错误里取出可读信息；缺省用本地化兜底文案。 */
function actionErrorMessage(err: unknown, fallback: string): string {
  const e = err as any;
  const raw = e?.response?.data?.message ?? e?.message;
  if (Array.isArray(raw)) return raw.join('；');
  return typeof raw === 'string' && raw.trim() ? raw : fallback;
}

type RetryableAction =
  | { kind: 'send'; text: string; clearInput: boolean }
  | { kind: 'upload'; file: File; msgType: number }
  | { kind: 'close' };

export function ChatWindow({
  conversation,
  onMessageSentAction,
  registerOnNewMessageAction,
  registerOnRecalledAction,
}: ChatWindowProps) {
  const { data: aiOpsFeatures } = useRequest(aiOpsApi.getFeatures);
  const [replyText, setReplyText] = useState('');
  const [sending, setSending] = useState(false);
  const [closing, setClosing] = useState(false);
  const [reopening, setReopening] = useState(false);
  const [showQuickReplies, setShowQuickReplies] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [nowTick, setNowTick] = useState(Date.now());
  const [claiming, setClaiming] = useState(false);
  // 写操作失败：保留错误文案与可重试动作，失败输入不被清空。
  const [actionError, setActionError] = useState('');
  const [retryAction, setRetryAction] = useState<RetryableAction | null>(null);
  useEffect(() => {
    const timer = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const [cursor, setCursor] = useState<number | undefined>(undefined);
  const [allMessages, setAllMessages] = useState<ChatMessage[]>([]);
  const [hasMore, setHasMore] = useState(true);
  const messagesScrollRef = useRef<HTMLDivElement>(null);
  const scrollParentRef = useRef<HTMLElement | null>(null);
  const nearBottomRef = useRef(true);
  const loadedOlderRef = useRef(false);
  const addToast = useToastStore((state) => state.addToast);

  const { t } = useTranslation();
  const user =
    conversation.members.find((m) => m.role !== 'OWNER') ??
    conversation.members[0];
  const displayName =
    user?.nickname ?? conversation.name ?? t('customerService.unknownUser');

  // ── 实时消息回调注册 ──────────────────────────────────────────
  useEffect(() => {
    registerOnNewMessageAction?.((msg) => {
      setAllMessages((prev) => {
        if (prev.some((m) => m.id === msg.id)) return prev;
        return [...prev, msg];
      });
    });
    registerOnRecalledAction?.((data) => {
      if (data.conversationId !== conversation.id) return;
      setAllMessages((prev) =>
        prev.map((m) =>
          m.id === data.messageId
            ? {
                ...m,
                isRecalled: true,
                content: t('customerService.messageRecalled'),
              }
            : m,
        ),
      );
    });
  }, [
    conversation.id,
    registerOnNewMessageAction,
    registerOnRecalledAction,
    t,
  ]);

  const { loading: loadingMsgs, run: fetchMessages } = useRequest(
    () =>
      chatApi.getMessages(conversation.id, { pageSize: 30 }, { trace: false }),
    {
      refreshDeps: [conversation.id],
      pollingInterval: 10000,
      onSuccess: (data) => {
        const sorted = [...data.list].reverse();
        if (loadedOlderRef.current) {
          // 已经翻过更早的消息：轮询只合并最新一页，不能把历史整段替换掉。
          setAllMessages((prev) => mergeChatMessages(prev, sorted));
          return;
        }
        setAllMessages(sorted);
        setCursor(data.nextCursor ?? undefined);
        setHasMore(data.nextCursor !== null);
      },
    },
  );

  const loadMore = useCallback(async () => {
    if (!hasMore || !cursor) return;
    const data = await chatApi.getMessages(conversation.id, {
      cursor,
      pageSize: 30,
    });
    const older = [...data.list].reverse();
    loadedOlderRef.current = true;
    setAllMessages((prev) => [...older, ...prev]);
    setCursor(data.nextCursor ?? undefined);
    setHasMore(data.nextCursor !== null);
  }, [conversation.id, cursor, hasMore]);

  useEffect(() => {
    // 实际滚动容器是外层 <main>（页面级滚动），不是消息区自己。
    // 在真实的 scroller 上判断“是否接近底部”，否则 nearBottom 恒为 true。
    const inner = messagesScrollRef.current;
    const scroller =
      (inner?.closest('main') as HTMLElement | null) ?? inner ?? null;
    scrollParentRef.current = scroller;
    nearBottomRef.current = true;
    if (!scroller) return;
    const handleScroll = () => {
      nearBottomRef.current =
        scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
    };
    scroller.addEventListener('scroll', handleScroll, { passive: true });
    handleScroll();
    return () => scroller.removeEventListener('scroll', handleScroll);
  }, [conversation.id]);

  useEffect(() => {
    // 只有用户本来就在底部时才自动滚到底，避免 10s 轮询打断阅读。
    if (!nearBottomRef.current) return;
    const scroller = scrollParentRef.current;
    if (scroller) {
      scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'smooth' });
      return;
    }
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [allMessages]);

  const handleSend = async (text?: string, clearInput?: boolean) => {
    const content = (text ?? replyText).trim();
    if (!content || sending) return;
    // 从输入框发送成功后才清空；快捷回复/重试不能顺手清掉用户正在写的草稿。
    const shouldClearInput = clearInput ?? text === undefined;
    setSending(true);
    setActionError('');
    try {
      await chatApi.reply(conversation.id, { content, type: 0 });
      if (shouldClearInput) setReplyText('');
      setRetryAction(null);
      fetchMessages();
      onMessageSentAction();
    } catch (err) {
      const message = actionErrorMessage(err, t('customerService.sendFailed'));
      // 失败时保留输入（replyText 不动），并给出可重试入口。
      setActionError(message);
      setRetryAction({
        kind: 'send',
        text: content,
        clearInput: shouldClearInput,
      });
      addToast('error', message);
    } finally {
      setSending(false);
    }
  };

  const handleFileUpload = async (file: File, msgType: number) => {
    setUploading(true);
    setActionError('');
    try {
      const tokenResult = await chatApi.getUploadToken(file.name, file.type);
      await fetch(tokenResult.url, {
        method: 'PUT',
        headers: { 'Content-Type': file.type },
        body: file,
      });
      const cdnUrl = tokenResult.cdnUrl ?? tokenResult.key;
      const meta: Record<string, unknown> = { fileName: file.name };
      if (msgType === 5) meta.fileSize = file.size;
      if (msgType === 1 && file.type.startsWith('image/')) {
        await new Promise<void>((resolve) => {
          const img = new window.Image();
          img.onload = () => {
            meta.w = img.naturalWidth;
            meta.h = img.naturalHeight;
            resolve();
          };
          img.onerror = () => resolve();
          img.src = URL.createObjectURL(file);
        });
      }
      await chatApi.reply(conversation.id, {
        content: cdnUrl,
        type: msgType,
        meta,
      });
      setRetryAction(null);
      fetchMessages();
      onMessageSentAction();
    } catch (err) {
      const message = actionErrorMessage(
        err,
        t('customerService.uploadFailed'),
      );
      setActionError(message);
      setRetryAction({ kind: 'upload', file, msgType });
      addToast('error', message);
    } finally {
      setUploading(false);
    }
  };

  const handleRecall = (messageId: string) => {
    ModalManager.open({
      title: t('customerService.recallTitle'),
      content: t('customerService.recallContent'),
      confirmText: t('customerService.recallConfirm'),
      onConfirm: async () => {
        try {
          await chatApi.forceRecall(messageId);
          fetchMessages();
        } catch {
          alert(t('customerService.recallFailed'));
        }
      },
    });
  };

  const handleClose = async () => {
    if (closing) return;
    setClosing(true);
    setActionError('');
    try {
      await chatApi.closeConversation(conversation.id, {
        reason: t('customerService.closeTicket'),
      });
      setRetryAction(null);
      onMessageSentAction();
      fetchMessages();
    } catch (err) {
      const message = actionErrorMessage(err, t('customerService.closeFailed'));
      setActionError(message);
      setRetryAction({ kind: 'close' });
      addToast('error', message);
    } finally {
      setClosing(false);
    }
  };

  const retryLastAction = () => {
    if (!retryAction) return;
    if (retryAction.kind === 'send') {
      void handleSend(retryAction.text, retryAction.clearInput);
    } else if (retryAction.kind === 'upload') {
      void handleFileUpload(retryAction.file, retryAction.msgType);
    } else {
      void handleClose();
    }
  };

  /**
   * 重开已关闭会话：CLOSED → 待接入队列，写系统消息 + 审计。
   * 409 = 会话已不是 CLOSED（可能被自动关闭/他人重开），刷新列表对齐。
   */
  const handleReopen = () => {
    ModalManager.open({
      title: '重开会话？',
      confirmText: '重开',
      renderChildren: (
        <label className="block text-sm">
          <span className="text-xs text-gray-500">
            重开原因（写入系统消息与审计，可选）
          </span>
          <input
            id="reopen-reason"
            maxLength={200}
            placeholder="例如：用户追加了新问题"
            className="mt-1 w-full rounded-lg border px-2 py-2 text-sm dark:border-white/10 dark:bg-gray-800"
          />
        </label>
      ),
      onConfirm: async () => {
        const reason = (
          document.getElementById('reopen-reason') as HTMLInputElement | null
        )?.value?.trim();
        setReopening(true);
        try {
          await chatApi.reopenConversation(conversation.id, {
            reason: reason || undefined,
          });
          addToast('info', '会话已重开，回到待接入队列');
          onMessageSentAction();
          fetchMessages();
        } catch (err: any) {
          addToast(
            'error',
            err?.response?.status === 409
              ? '会话已不是已关闭状态，列表已刷新'
              : (err?.message ?? '重开失败，请重试'),
          );
          onMessageSentAction();
        } finally {
          setReopening(false);
        }
      },
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  /**
   * 认领排队中的会话（#98 AC-2）。
   * 409 = 被别的客服抢先，刷新列表让 UI 对齐真实归属。
   */
  const handleClaim = async () => {
    setClaiming(true);
    try {
      await chatApi.claim(conversation.id);
      onMessageSentAction();
    } catch (err: any) {
      const status = err?.response?.status;
      addToast(
        'error',
        status === 409
          ? '会话已被其他客服认领，列表已刷新'
          : '认领会话失败，请重试',
      );
      onMessageSentAction();
    } finally {
      setClaiming(false);
    }
  };

  const isClosed = conversation.status === 2;
  const handoff = describeHandoff(conversation, nowTick);
  const countdown = formatCountdown(handoff.countdownSeconds);
  const handoffText = handoffLabel(handoff, t);

  return (
    <div className="flex flex-col h-full">
      {/* 顶栏 */}
      <div className="flex items-center justify-between px-5 py-3 border-b border-gray-100 dark:border-white/10 bg-white dark:bg-gray-900">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-full bg-gradient-to-br from-teal-400 to-teal-600 flex items-center justify-center text-white text-sm font-semibold">
            {Array.from(displayName)[0].toUpperCase()}
          </div>
          <div>
            <p className="text-sm font-semibold text-gray-900 dark:text-white">
              {displayName}
            </p>
            <p className="text-xs text-gray-400">
              {conversation.id.slice(0, 12)}…
            </p>
            <p className="text-xs text-gray-500 dark:text-gray-400">
              {handoffText}
              {countdown ? ` · ${countdown}` : ''}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {!isClosed && (
            <>
              {handoff.tone === 'waiting' && (
                <button
                  onClick={() => void handleClaim()}
                  disabled={claiming}
                  className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-teal-600 text-white hover:bg-teal-700 transition-colors disabled:opacity-50"
                >
                  {claiming
                    ? t('customerService.claiming')
                    : t('customerService.claim')}
                </button>
              )}
              {handoff.tone !== 'waiting' && (
                <button
                  onClick={async () => {
                    try {
                      if (handoff.tone === 'human') {
                        if (
                          !window.confirm(
                            t('customerService.handoffConfirmReturn'),
                          )
                        ) {
                          return;
                        }
                        await chatApi.switchHandler(conversation.id, 'ai');
                      } else {
                        await chatApi.switchHandler(conversation.id, 'human');
                        try {
                          await chatApi.claim(conversation.id);
                        } catch {
                          // 已进入待接入队列，认领失败不影响状态。
                        }
                      }
                      onMessageSentAction();
                    } catch (err: any) {
                      addToast(
                        'error',
                        err?.message ??
                          t('customerService.handoffSwitchFailed'),
                      );
                    }
                  }}
                  className={`flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg border transition-colors ${
                    handoff.tone === 'human'
                      ? 'border-purple-200 dark:border-purple-500/30 text-purple-600 dark:text-purple-400 hover:bg-purple-50 dark:hover:bg-purple-500/10'
                      : 'border-teal-200 dark:border-teal-500/30 text-teal-600 dark:text-teal-400 hover:bg-teal-50 dark:hover:bg-teal-500/10'
                  }`}
                >
                  {handoff.tone === 'human'
                    ? t('customerService.handoffSwitchToAi')
                    : t('customerService.handoffSwitchToHuman')}
                </button>
              )}
              <button
                onClick={() => void handleClose()}
                disabled={closing}
                className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg border border-orange-200 dark:border-orange-500/30 text-orange-600 dark:text-orange-400 hover:bg-orange-50 dark:hover:bg-orange-500/10 transition-colors disabled:opacity-50"
              >
                <X size={12} />
                {closing
                  ? t('customerService.closing')
                  : t('customerService.closeTicket')}
              </button>
            </>
          )}
          {isClosed && (
            <button
              onClick={handleReopen}
              disabled={reopening}
              className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-teal-600 text-white hover:bg-teal-700 transition-colors disabled:opacity-50"
            >
              <RotateCcw size={12} />
              {reopening ? '重开中…' : '重开会话'}
            </button>
          )}
          <button
            onClick={fetchMessages}
            disabled={loadingMsgs}
            className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-white/5 transition-colors"
          >
            <RefreshCw
              size={14}
              className={loadingMsgs ? 'animate-spin' : ''}
            />
          </button>
        </div>
      </div>

      {/* 消息区 */}
      <div
        ref={messagesScrollRef}
        className="flex-1 overflow-y-auto px-5 py-4 space-y-3 bg-gray-50 dark:bg-gray-950"
      >
        {hasMore && (
          <div className="flex justify-center">
            <button
              onClick={() => void loadMore()}
              className="flex items-center gap-1.5 text-xs text-gray-400 hover:text-teal-500 transition-colors"
            >
              <ChevronUp size={14} />
              {t('customerService.loadEarlier')}
            </button>
          </div>
        )}

        {loadingMsgs && allMessages.length === 0 && (
          <div className="flex justify-center py-8 text-gray-400 text-sm">
            {t('customerService.loadingMessages')}
          </div>
        )}

        {!loadingMsgs && allMessages.length === 0 && (
          <div className="flex flex-col items-center justify-center py-12 text-gray-400">
            <MessageSquare size={32} className="mb-2 opacity-40" />
            <p className="text-sm">{t('customerService.noMessages')}</p>
          </div>
        )}

        {allMessages.map((msg) => (
          <MessageBubble
            key={msg.id}
            msg={msg}
            conversationId={conversation.id}
            feedbackUiEnabled={aiOpsFeatures?.feedbackUiEnabled ?? false}
            onRecallAction={handleRecall}
          />
        ))}
        <div ref={messagesEndRef} />
      </div>

      {/* 回复栏 */}
      {isClosed ? (
        <div className="px-5 py-4 border-t border-gray-100 dark:border-white/10 bg-white dark:bg-gray-900 text-center text-sm text-gray-400">
          {t('customerService.conversationClosed')}
        </div>
      ) : (
        <div className="px-5 py-3 border-t border-gray-100 dark:border-white/10 bg-white dark:bg-gray-900">
          <input
            ref={imageInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleFileUpload(file, 1);
              e.target.value = '';
            }}
          />
          <input
            ref={fileInputRef}
            type="file"
            accept="*"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleFileUpload(file, 5);
              e.target.value = '';
            }}
          />

          <div className="relative">
            {actionError ? (
              <div
                role="alert"
                className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-600 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-400"
              >
                <span className="min-w-0 break-words">{actionError}</span>
                <span className="flex flex-shrink-0 items-center gap-2">
                  {retryAction ? (
                    <button
                      type="button"
                      onClick={retryLastAction}
                      disabled={sending || uploading || closing}
                      className="rounded-md border border-red-300 px-2 py-0.5 transition-colors hover:bg-red-100 disabled:opacity-40 dark:border-red-800 dark:hover:bg-red-900/40"
                    >
                      {t('customerService.retry')}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => {
                      setActionError('');
                      setRetryAction(null);
                    }}
                    className="text-red-400 transition-colors hover:text-red-600 dark:hover:text-red-300"
                  >
                    {t('customerService.dismiss')}
                  </button>
                </span>
              </div>
            ) : null}
            {showQuickReplies && (
              <QuickRepliesPanel
                onSelectAction={(text) => setReplyText(text)}
                onCloseAction={() => setShowQuickReplies(false)}
              />
            )}

            <div className="flex items-end gap-2">
              <div className="flex items-center gap-1 mb-1">
                <button
                  onClick={() => setShowQuickReplies((v) => !v)}
                  title={t('customerService.quickReplies')}
                  className={`p-1.5 rounded-lg transition-colors ${
                    showQuickReplies
                      ? 'text-yellow-500 bg-yellow-50 dark:bg-yellow-500/10'
                      : 'text-gray-400 hover:text-yellow-500 hover:bg-gray-100 dark:hover:bg-white/5'
                  }`}
                >
                  <Zap size={15} />
                </button>
                <button
                  onClick={() => imageInputRef.current?.click()}
                  disabled={uploading}
                  title={t('customerService.sendImage')}
                  className="p-1.5 rounded-lg text-gray-400 hover:text-teal-500 hover:bg-gray-100 dark:hover:bg-white/5 transition-colors disabled:opacity-40"
                >
                  <ImageIcon size={15} />
                </button>
                <button
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploading}
                  title={t('customerService.sendFile')}
                  className="p-1.5 rounded-lg text-gray-400 hover:text-teal-500 hover:bg-gray-100 dark:hover:bg-white/5 transition-colors disabled:opacity-40"
                >
                  <Paperclip size={15} />
                </button>
              </div>

              <textarea
                rows={2}
                value={replyText}
                onChange={(e) => setReplyText(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={
                  uploading
                    ? t('customerService.uploading')
                    : t('customerService.replyPlaceholder')
                }
                disabled={uploading}
                className="flex-1 resize-none text-sm px-3 py-2 rounded-xl border border-gray-200 dark:border-white/10 bg-gray-50 dark:bg-white/5 text-gray-900 dark:text-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-teal-500/50 focus:border-teal-400 disabled:opacity-60"
              />
              <button
                onClick={() => void handleSend()}
                disabled={
                  (!replyText.trim() && !uploading) || sending || uploading
                }
                className="flex-shrink-0 flex items-center justify-center w-9 h-9 rounded-xl bg-teal-500 text-white hover:bg-teal-600 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                {sending ? (
                  <RefreshCw size={14} className="animate-spin" />
                ) : (
                  <Send size={15} />
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
