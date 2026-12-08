'use client';

import { useState } from 'react';
import { useRequest } from 'ahooks';
import { Button } from '@repo/ui';
import { aiQualityApi } from '@/api';
import { AiErrorBanner } from './AiErrorBanner';
import { errorMessage } from '@/lib/ai-ops-render-state';
import { canSwitchReleaseGate, useAiOpsRole } from '@/lib/ai-ops-permissions';
import type { ReleaseGateMode } from '@/type/types';

const CARD_CLASS =
  'rounded-xl border border-gray-100 bg-white p-4 dark:border-white/10 dark:bg-gray-900';

/** 发布门禁模式：页面只展示中文语义，原始枚举留在 title/接口里。 */
const GATE_MODE_LABELS: Record<ReleaseGateMode, string> = {
  advisory: '仅提示',
  enforce: '强制拦截',
};

function gateModeLabel(mode?: string | null): string {
  if (!mode) return '未知';
  return GATE_MODE_LABELS[mode as ReleaseGateMode] ?? mode;
}

/**
 * 发布门禁开关：只对 ADMIN/SUPER_ADMIN 渲染，非管理员不发 GET。
 * 应用侧是单一真源；部署侧读取顺序由 CI 决定，页面不重复展示两份同值卡。
 */
export function ReleaseGatePanel() {
  const role = useAiOpsRole();
  const canSwitch = canSwitchReleaseGate(role);

  const { data, loading, error, refresh } = useRequest(
    () => aiQualityApi.getReleaseGateMode(),
    { ready: canSwitch },
  );
  const [actionError, setActionError] = useState<string | null>(null);

  const { run: applyMode, loading: saving } = useRequest(
    async (mode: ReleaseGateMode) => {
      setActionError(null);
      try {
        await aiQualityApi.setReleaseGateMode(mode);
        // 切换会写一条审计，刷新开关本身即可看到最新值。
        await refresh();
      } catch (err) {
        setActionError(errorMessage(err));
      }
    },
    { manual: true },
  );

  if (!canSwitch) return null;

  return (
    <section className={CARD_CLASS}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">发布门禁</h2>
          <p className="mt-1 text-xs text-gray-500">
            仅提示只记录风险；强制拦截会阻止不合规发布。切换会写一条审计。
          </p>
        </div>
        <div className="text-right">
          <div
            className="text-sm font-medium"
            title={data?.mode ?? undefined}
          >
            {loading ? '加载中…' : gateModeLabel(data?.mode)}
          </div>
          <div className="text-[11px] text-gray-400">
            {data?.source === 'db'
              ? '来自显式配置'
              : '缺失/非法/读取失败，按「仅提示」回落'}
          </div>
        </div>
      </div>

      <p className="mt-2 text-[11px] text-gray-400">
        部署侧取值顺序：证据 releaseGateMode → 本次部署输入 → 仓库变量
        EVAL_GATE_MODE → advisory。应用无法直接读取 CI 变量。
      </p>

      {error ? (
        <div className="mt-3">
          <AiErrorBanner message="发布开关加载失败，请重试" onRetry={refresh} />
        </div>
      ) : null}
      {actionError ? (
        <div className="mt-3">
          <AiErrorBanner message={actionError} />
        </div>
      ) : null}

      <div className="mt-3 flex flex-wrap gap-2">
        {(['advisory', 'enforce'] as const).map((mode) => (
          <Button
            key={mode}
            size="sm"
            variant={data?.mode === mode ? 'primary' : 'outline'}
            disabled={saving || loading || data?.mode === mode}
            onClick={() => applyMode(mode)}
          >
            切到{GATE_MODE_LABELS[mode]}
          </Button>
        ))}
      </div>
    </section>
  );
}
