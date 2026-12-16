import { existsSync } from 'node:fs';
import path from 'node:path';

export const DEFAULT_CONVERSATION_DATASET = 'conversation-golden';
export const DEFAULT_CONVERSATION_SELECTION =
  'tools/eval/conversation/selection-2026-11-21.jsonl';

export interface ConversationDatasetProvenance {
  datasetId: string;
  datasetName: string;
  versionId: string;
  version: number;
  contentHash: string;
  offline: boolean;
}

export interface ResolvedConversationEvalArgs {
  datasetName: string;
  versionId: string | undefined;
  offline: boolean;
  selectionPath: string;
  legacySelection: boolean;
}

export interface ResolveConversationEvalArgsOptions {
  env?: Record<string, string | undefined>;
  cwd?: string;
  fileExists?: (absolutePath: string) => boolean;
}

/**
 * 解析会话评测入口参数。
 *
 * - --dataset <name|id> 是已发布数据集（默认 conversation-golden）；
 * - --version-id / --offline 与其它入口语义一致，支持环境变量兜底；
 * - --selection 是临时采样输入，不迁入题集；
 * - 兼容旧用法 --dataset <selection.jsonl>：当值是 JSON/JSONL 路径或本地已存在的
 *   文件时，按临时 selection 处理并保留默认数据集。
 */
export function resolveConversationEvalArgs(
  args: string[],
  options: ResolveConversationEvalArgsOptions = {},
): ResolvedConversationEvalArgs {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const fileExists = options.fileExists ?? ((absolutePath: string) => existsSync(absolutePath));

  const argValue = (name: string): string | undefined => {
    const prefix = `--${name}=`;
    const inline = args.find((arg) => arg.startsWith(prefix));
    if (inline) return inline.slice(prefix.length);
    const index = args.indexOf(`--${name}`);
    return index >= 0 ? args[index + 1] : undefined;
  };

  const rawDataset = argValue('dataset')?.trim() || undefined;
  const hasJsonExtension =
    rawDataset !== undefined &&
    (rawDataset.toLowerCase().endsWith('.jsonl') ||
      rawDataset.toLowerCase().endsWith('.json'));
  const looksLikePath =
    rawDataset !== undefined &&
    (hasJsonExtension ||
      ((rawDataset.includes('/') || rawDataset.includes('\\')) &&
        fileExists(path.resolve(cwd, rawDataset))));
  const legacySelection = Boolean(looksLikePath);

  const selectionPath =
    (legacySelection ? rawDataset : undefined) ??
    argValue('selection')?.trim() ??
    DEFAULT_CONVERSATION_SELECTION;

  const rawVersionId =
    argValue('version-id')?.trim() ||
    env.EVAL_DATASET_VERSION_ID?.trim() ||
    env.EVAL_VERSION_ID?.trim() ||
    undefined;
  const offlineEnv = String(env.EVAL_OFFLINE ?? '')
    .trim()
    .toLowerCase();
  const offline =
    args.includes('--offline') ||
    offlineEnv === '1' ||
    offlineEnv === 'true' ||
    offlineEnv === 'yes';

  return {
    datasetName:
      !legacySelection && rawDataset
        ? rawDataset
        : DEFAULT_CONVERSATION_DATASET,
    versionId: rawVersionId,
    offline,
    selectionPath,
    legacySelection,
  };
}

/** 会话报告同时保留 selection 版本字段与已发布数据集 provenance。 */
export function buildConversationProvenance(
  provenance: ConversationDatasetProvenance,
  selectionVersion: string,
): {
  dataset: string;
  datasetSource: 'db';
  datasetProvenance: ConversationDatasetProvenance;
  datasetVersionId: string;
  datasetVersionNumber: number;
  datasetContentHash: string;
  datasetOffline: boolean;
  selectionVersion: string;
} {
  const normalized: ConversationDatasetProvenance = {
    datasetId: provenance.datasetId,
    datasetName: provenance.datasetName,
    versionId: provenance.versionId,
    version: provenance.version,
    contentHash: provenance.contentHash,
    offline: Boolean(provenance.offline),
  };
  return {
    dataset: normalized.datasetName,
    datasetSource: 'db',
    datasetProvenance: normalized,
    datasetVersionId: normalized.versionId,
    datasetVersionNumber: normalized.version,
    datasetContentHash: normalized.contentHash,
    datasetOffline: normalized.offline,
    selectionVersion,
  };
}
