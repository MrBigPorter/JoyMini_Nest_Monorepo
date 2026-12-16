/**
 * 数据集治理元数据与冻结保护。
 *
 * 治理字段保存在 AiEvalDataset.metadata JSON 中，旧数据为 null 时按默认
 * active 解释；`frozen=true` 与 `status=frozen` 任一命中即只读。
 */
export const EVAL_DATASET_STATUSES = ['active', 'frozen', 'archived'] as const;
export type EvalDatasetStatus = (typeof EVAL_DATASET_STATUSES)[number];

export interface EvalDatasetMetadata {
  purpose?: string;
  status: EvalDatasetStatus;
  owner?: string;
  frozen: boolean;
  system: boolean;
  canonicalFor?: string;
  [key: string]: unknown;
}

export type EvalDatasetCategory =
  | 'canonical'
  | 'frozen'
  | 'archived'
  | 'system'
  | 'active';

export interface EvalDatasetGovernance {
  purpose: string | null;
  status: EvalDatasetStatus;
  owner: string | null;
  frozen: boolean;
  system: boolean;
  canonicalFor: string | null;
  category: EvalDatasetCategory;
}

function asRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== ''
    ? value.trim()
    : undefined;
}

export function normalizeDatasetMetadata(
  raw: unknown,
  name?: string | null,
): EvalDatasetMetadata {
  const source = asRecord(raw);
  const statusValue = optionalString(source.status);
  const status: EvalDatasetStatus =
    statusValue &&
    (EVAL_DATASET_STATUSES as readonly string[]).includes(statusValue)
      ? (statusValue as EvalDatasetStatus)
      : 'active';
  const frozen = source.frozen === true || status === 'frozen';
  const system =
    source.system === true ||
    (typeof name === 'string' &&
      name.trim().toLowerCase().startsWith('e2e:'));

  const normalized: EvalDatasetMetadata = {
    ...source,
    status,
    frozen,
    system,
  };
  const purpose = optionalString(source.purpose);
  if (purpose) normalized.purpose = purpose;
  const owner = optionalString(source.owner);
  if (owner) normalized.owner = owner;
  const canonicalFor = optionalString(source.canonicalFor);
  if (canonicalFor) normalized.canonicalFor = canonicalFor;
  return normalized;
}

export function isDatasetFrozen(metadata: unknown): boolean {
  const source = asRecord(metadata);
  return source.frozen === true || source.status === 'frozen';
}

export function datasetGovernance(
  dataset: { name?: string | null; metadata?: unknown } | null | undefined,
): EvalDatasetGovernance {
  const normalized = normalizeDatasetMetadata(
    dataset?.metadata,
    dataset?.name,
  );
  const frozen = isDatasetFrozen(dataset?.metadata) || normalized.frozen;
  let category: EvalDatasetCategory = 'active';
  if (normalized.system) category = 'system';
  else if (frozen) category = 'frozen';
  else if (normalized.status === 'archived') category = 'archived';
  else if (normalized.canonicalFor) category = 'canonical';
  return {
    purpose: (normalized.purpose as string | undefined) ?? null,
    status: normalized.status,
    owner: (normalized.owner as string | undefined) ?? null,
    frozen,
    system: normalized.system,
    canonicalFor: (normalized.canonicalFor as string | undefined) ?? null,
    category,
  };
}
