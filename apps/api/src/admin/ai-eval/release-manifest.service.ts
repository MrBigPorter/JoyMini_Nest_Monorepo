import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { isPrismaUniqueConstraintError } from '@api/common/prisma/prisma-error';
import { CorpusFingerprintService } from '@api/common/knowledge/corpus-fingerprint.service';
import {
  UNKNOWN_VERSION,
  computeIndexVersion,
  computePromptVersion,
  resolveReleaseCodeSha,
  resolveReleaseEnv,
} from './release-version.util';

export type ReleaseManifestStatus = 'COMPLETE' | 'INCOMPLETE' | 'MISSING';

export interface ReleaseManifestView {
  env: string;
  codeSha: string;
  status: ReleaseManifestStatus;
  kbVer: string | null;
  promptVer: string | null;
  indexVer: string | null;
  missing: Array<{ id: string; reason: string }>;
  sourceRunId: string | null;
  revision: number;
  history: unknown[];
  updatedAt: Date;
}

export interface MissingVersionItem {
  id: string;
  reason: string;
}

interface ManifestValues {
  status: ReleaseManifestStatus;
  kbVer: string | null;
  promptVer: string | null;
  indexVer: string | null;
  missing: MissingVersionItem[];
}

/**
 * 发布版本清单的读写。
 *
 * 生成时机只有一个：外部 harness 结果落库之后（`ingestExternalResults`）。
 * 证据端点只读，不在 GET 里补清单；唯一例外是回滚标记（见 `markMissing`）。
 */
@Injectable()
export class ReleaseManifestService {
  private readonly logger = new Logger(ReleaseManifestService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly corpusFingerprint: CorpusFingerprintService,
  ) {}

  /** 当前生效提示词版本摘要；零条或查询失败由调用方按读取失败处理。 */
  async currentPromptVersion(): Promise<string> {
    const rows = await this.prisma.knowledgePrompt.findMany({
      where: { status: 'active' },
      select: { name: true, activeVersion: true },
    });
    return computePromptVersion(rows);
  }

  async find(
    env: string,
    codeSha: string,
  ): Promise<ReleaseManifestView | null> {
    const row = await this.prisma.aiReleaseManifest.findUnique({
      where: { env_codeSha: { env, codeSha } },
    });
    return row ? this.toView(row) : null;
  }

  /**
   * 由一次外部运行生成 / 更新清单。
   *
   * 同值重复运行是 no-op；版本发生变化时更新当前行、`revision + 1`，
   * 旧值追加进 `history`，不并存第二行（幂等键 = 环境 + codeSha）。
   * 版本读取失败不抛错、不填默认值：落 `INCOMPLETE` 并记录每一项原因，
   * 让证据阶段显式失败。
   */
  async ensureFromRun(runId: string): Promise<ReleaseManifestView | null> {
    const run = await this.prisma.aiEvalRun.findUnique({
      where: { id: runId },
      select: { id: true, mode: true },
    });
    if (!run || run.mode !== 'EXTERNAL') return null;

    const env = resolveReleaseEnv();
    const codeSha = resolveReleaseCodeSha();
    const missing: MissingVersionItem[] = [];

    let kbVer: string | null = null;
    let indexVer: string | null = null;
    let promptVer: string | null = null;

    try {
      const corpus = await this.corpusFingerprint.getCurrent();
      kbVer = corpus.fingerprint;
      indexVer = computeIndexVersion(corpus.docs);
    } catch (error: any) {
      const reason = error?.message ?? String(error);
      missing.push({ id: 'kbVer', reason: `语料指纹读取失败：${reason}` });
      missing.push({
        id: 'indexVer',
        reason: `索引激活版本读取失败：${reason}`,
      });
    }

    try {
      promptVer = await this.currentPromptVersion();
    } catch (error: any) {
      missing.push({
        id: 'promptVer',
        reason: `提示词版本读取失败：${error?.message ?? String(error)}`,
      });
    }

    if (env === UNKNOWN_VERSION) {
      missing.push({ id: 'env', reason: '环境标识缺失（APP_ENV / NODE_ENV）' });
    }
    if (codeSha === UNKNOWN_VERSION) {
      missing.push({
        id: 'codeSha',
        reason: '代码版本缺失（APP_VERSION / GIT_SHA）',
      });
    }

    const values: ManifestValues = {
      status: missing.length === 0 ? 'COMPLETE' : 'INCOMPLETE',
      kbVer,
      promptVer,
      indexVer,
      missing,
    };
    return this.upsert(env, codeSha, runId, values);
  }

  /**
   * 回滚到没有清单的旧发布：允许放行，但发布记录必须显式标记缺失。
   *
   * 只有 ADMIN / SUPER_ADMIN 触发证据读取时才写；VIEWER 只读不写。
   * 已有记录（COMPLETE / INCOMPLETE）不降级。
   */
  async markMissing(
    env: string,
    codeSha: string,
    runId: string | null,
  ): Promise<ReleaseManifestView | null> {
    if (
      !env ||
      !codeSha ||
      env === UNKNOWN_VERSION ||
      codeSha === UNKNOWN_VERSION
    ) {
      return null;
    }
    const existing = await this.find(env, codeSha);
    if (existing) return existing;

    try {
      await this.prisma.aiReleaseManifest.create({
        data: {
          env,
          codeSha,
          status: 'MISSING',
          sourceRunId: runId,
          missing: [
            {
              id: 'releaseManifest',
              reason: '该发布没有版本清单（可能为旧版本回滚）',
            },
          ] as any,
        },
      });
    } catch (error) {
      // 并发创建：唯一约束收敛到先写者，读回即可。
      if (!isPrismaUniqueConstraintError(error)) throw error;
    }
    return this.find(env, codeSha);
  }

  private async upsert(
    env: string,
    codeSha: string,
    runId: string,
    values: ManifestValues,
  ): Promise<ReleaseManifestView> {
    const existing = await this.find(env, codeSha);
    if (!existing) {
      try {
        const created = await this.prisma.aiReleaseManifest.create({
          data: {
            env,
            codeSha,
            status: values.status,
            kbVer: values.kbVer,
            promptVer: values.promptVer,
            indexVer: values.indexVer,
            sourceRunId: runId,
            missing: values.missing as any,
          },
        });
        return this.toView(created);
      } catch (error) {
        if (!isPrismaUniqueConstraintError(error)) throw error;
        return this.upsert(env, codeSha, runId, values);
      }
    }

    if (this.sameValues(existing, values)) return existing;

    const history = Array.isArray(existing.history)
      ? [...existing.history]
      : [];
    const updated = await this.prisma.aiReleaseManifest.update({
      where: { env_codeSha: { env, codeSha } },
      data: {
        status: values.status,
        kbVer: values.kbVer,
        promptVer: values.promptVer,
        indexVer: values.indexVer,
        sourceRunId: runId,
        missing: values.missing as any,
        revision: existing.revision + 1,
        history: [
          ...history,
          {
            revision: existing.revision,
            status: existing.status,
            kbVer: existing.kbVer,
            promptVer: existing.promptVer,
            indexVer: existing.indexVer,
            missing: existing.missing,
            updatedAt: existing.updatedAt.toISOString(),
          },
        ] as any,
      },
    });
    return this.toView(updated);
  }

  private sameValues(
    existing: ReleaseManifestView,
    values: ManifestValues,
  ): boolean {
    return (
      existing.status === values.status &&
      existing.kbVer === values.kbVer &&
      existing.promptVer === values.promptVer &&
      existing.indexVer === values.indexVer &&
      JSON.stringify(existing.missing) === JSON.stringify(values.missing)
    );
  }

  private toView(row: any): ReleaseManifestView {
    return {
      env: row.env,
      codeSha: row.codeSha,
      status: row.status,
      kbVer: row.kbVer ?? null,
      promptVer: row.promptVer ?? null,
      indexVer: row.indexVer ?? null,
      missing: Array.isArray(row.missing) ? row.missing : [],
      sourceRunId: row.sourceRunId ?? null,
      revision: row.revision,
      history: Array.isArray(row.history) ? row.history : [],
      updatedAt: row.updatedAt,
    };
  }
}
