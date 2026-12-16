'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';

export interface DatasetDetailTab {
  key: string;
  label: string;
  content: ReactNode;
}

interface Props {
  open: boolean;
  title: string;
  badge?: ReactNode;
  banner?: ReactNode;
  tabs: DatasetDetailTab[];
  onClose: () => void;
  defaultTab?: string;
}

/**
 * 数据集详情右侧抽屉：固定头部 + 内部 Tab，内容区独立滚动。
 * 关闭方式：X 按钮 / 遮罩点击 / Escape。
 */
export function DatasetDetailDrawer({
  open,
  title,
  badge,
  banner,
  tabs,
  onClose,
  defaultTab,
}: Props) {
  const initialTab = defaultTab ?? tabs[0]?.key ?? '';
  const [activeTab, setActiveTab] = useState(initialTab);

  useEffect(() => {
    if (!open) return;
    setActiveTab(defaultTab ?? tabs[0]?.key ?? '');
    // 仅在打开或切换数据集时重置，不因 tabs 引用变化重置。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, title, defaultTab]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/30"
      role="presentation"
      onClick={onClose}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="dataset-drawer-panel flex h-full w-full max-w-2xl flex-col bg-white shadow-xl dark:bg-gray-900"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-gray-100 px-5 pb-3 pt-5 dark:border-white/10">
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold">{title}</h2>
            {badge ? (
              <div className="mt-1 flex flex-wrap items-center gap-2">
                {badge}
              </div>
            ) : null}
          </div>
          <button
            type="button"
            aria-label="关闭数据集详情"
            onClick={onClose}
            className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-white/5 dark:hover:text-gray-200"
          >
            <X size={16} />
          </button>
        </div>

        <div
          role="tablist"
          aria-label="数据集详情"
          className="flex flex-wrap gap-1 border-b border-gray-100 px-5 dark:border-white/10"
        >
          {tabs.map((tab) => {
            const active = tab.key === activeTab;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(tab.key)}
                className={
                  active
                    ? '-mb-px border-b-2 border-primary-500 px-3 py-2 text-sm font-medium text-primary-600 dark:text-primary-300'
                    : '-mb-px border-b-2 border-transparent px-3 py-2 text-sm text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200'
                }
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          {banner ? <div className="mb-3">{banner}</div> : null}
          {tabs.map((tab) => (
            <div
              key={tab.key}
              role="tabpanel"
              aria-label={tab.label}
              className={tab.key === activeTab ? 'block' : 'hidden'}
            >
              {tab.content}
            </div>
          ))}
        </div>
      </aside>
    </div>
  );
}
