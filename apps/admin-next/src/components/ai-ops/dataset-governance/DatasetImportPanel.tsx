'use client';

import { useMemo, useState } from 'react';
import { Button } from '@repo/ui';
import { aiQualityApi } from '@/api';
import type { EvalObjectSchema, EvalPrecheckResponse } from '@/type/types';
import {
  buildCaseTemplate,
  buildCsvTemplate,
  buildExportFile,
  downloadTextFile,
  errorMessage,
  formatPathLabel,
  normalizeDatasetSchema,
  parseImportText,
} from './dataset-governance-lib';

interface Props {
  datasetId: string;
  schema: EvalObjectSchema | null | undefined;
  activeVersionId?: string | null;
  canWrite?: boolean;
  readOnly?: boolean;
  readOnlyReason?: string;
  onImported?: () => void;
}

const IMPORT_BATCH_SIZE = 100;

function csvEscape(value: unknown): string {
  const raw = value == null ? '' : String(value);
  if (/[",\n]/.test(raw)) return `"${raw.replace(/"/g, '""')}"`;
  return raw;
}

async function readFileContent(file: File): Promise<string> {
  if (typeof (file as any).text === 'function') {
    return (file as any).text();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('文件读取失败'));
    reader.readAsText(file);
  });
}

function exportRow(row: Record<string, any>) {
  const result: Record<string, any> = {
    externalKey: row.externalKey ?? undefined,
    question: row.question,
    answer: row.answer ?? '',
  };
  if (row.expect !== undefined && row.expect !== null)
    result.expect = row.expect;
  if (row.expected !== undefined && row.expected !== null)
    result.expected = row.expected;
  if (row.expectedAnswer !== undefined && row.expectedAnswer !== null)
    result.expectedAnswer = row.expectedAnswer;
  if (
    Array.isArray(row.requiredFacts) &&
    row.requiredFacts.length > 0
  )
    result.requiredFacts = row.requiredFacts;
  if (row.metadata !== undefined && row.metadata !== null)
    result.metadata = row.metadata;
  if (Array.isArray(row.tags) && row.tags.length > 0) result.tags = row.tags;
  return result;
}

export function DatasetImportPanel({
  datasetId,
  schema,
  activeVersionId,
  canWrite = true,
  readOnly = false,
  readOnlyReason,
  onImported,
}: Props) {
  const normalized = useMemo(() => normalizeDatasetSchema(schema), [schema]);
  const writable = canWrite && !readOnly;

  const [text, setText] = useState('');
  const [filename, setFilename] = useState('');
  const [localErrors, setLocalErrors] = useState<
    Array<{ row: number; message: string }>
  >([]);
  const [preview, setPreview] = useState<EvalPrecheckResponse | null>(null);
  const [parsedRows, setParsedRows] = useState<Array<Record<string, any>>>([]);
  const [acknowledgeBlocking, setAcknowledgeBlocking] = useState(false);
  const [checking, setChecking] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState('');
  const [importError, setImportError] = useState('');
  const [importMessage, setImportMessage] = useState('');
  const [exportFormat, setExportFormat] = useState<'jsonl' | 'json' | 'csv'>(
    'jsonl',
  );
  const [exporting, setExporting] = useState(false);

  const editText = (value: string, nextFilename?: string) => {
    setText(value);
    if (nextFilename !== undefined) setFilename(nextFilename);
    setLocalErrors([]);
    setPreview(null);
    setParsedRows([]);
    setAcknowledgeBlocking(false);
    setError('');
    setImportError('');
    setImportMessage('');
  };

  const runPrecheck = async () => {
    if (!text.trim()) {
      setLocalErrors([{ row: 1, message: '请上传文件或粘贴导入内容' }]);
      setPreview(null);
      return;
    }
    const parsed = parseImportText(text, filename || undefined);
    if (parsed.errors.length > 0 || parsed.rows.length === 0) {
      setLocalErrors(
        parsed.errors.length > 0
          ? parsed.errors
          : [{ row: 1, message: '没有可导入的用例' }],
      );
      setPreview(null);
      setParsedRows([]);
      return;
    }
    setLocalErrors([]);
    setChecking(true);
    setError('');
    setImportError('');
    setImportMessage('');
    try {
      const response = await aiQualityApi.precheckDatasetImport(datasetId, {
        rows: parsed.rows as any,
        sourceFormat: parsed.format,
        allowHoldoutLeak: acknowledgeBlocking,
      });
      setPreview(response);
      setParsedRows(parsed.rows);
      setAcknowledgeBlocking(false);
    } catch (err) {
      setPreview(null);
      setError(errorMessage(err, '预校验失败'));
    } finally {
      setChecking(false);
    }
  };

  const blockingWarnings = (preview?.warnings ?? []).filter(
    (warning) => warning.severity === 'blocking',
  );
  const hasErrors =
    localErrors.length > 0 || (preview?.errors?.length ?? 0) > 0;
  const canConfirm =
    writable &&
    !!preview &&
    !hasErrors &&
    !checking &&
    !importing &&
    (blockingWarnings.length === 0 || acknowledgeBlocking);

  const confirmImport = async () => {
    if (!canConfirm || parsedRows.length === 0) return;
    setImporting(true);
    setImportError('');
    setImportMessage('');
    try {
      let created = 0;
      let updated = 0;
      let skipped = 0;
      let failed = 0;
      for (
        let start = 0;
        start < parsedRows.length;
        start += IMPORT_BATCH_SIZE
      ) {
        const chunk = parsedRows.slice(start, start + IMPORT_BATCH_SIZE);
        const result = await aiQualityApi.importDatasetCases(datasetId, {
          cases: chunk as any,
        });
        created += result?.created ?? 0;
        updated += result?.updated ?? 0;
        skipped += result?.skipped?.length ?? 0;
        failed += result?.failed?.length ?? 0;
      }
      setImportMessage(
        `导入完成：新增 ${created} 条，更新 ${updated} 条，跳过 ${skipped} 条${
          failed > 0 ? `，失败 ${failed} 条` : ''
        }`,
      );
      onImported?.();
    } catch (err) {
      setImportError(errorMessage(err, '导入失败，请重试'));
    } finally {
      setImporting(false);
    }
  };

  const downloadErrors = () => {
    const lines = ['行号,外部键,字段路径,字段名,错误码,原因'];
    for (const item of localErrors) {
      lines.push(
        [item.row, '', '', '', 'PARSE_ERROR', item.message]
          .map(csvEscape)
          .join(','),
      );
    }
    for (const item of preview?.errors ?? []) {
      lines.push(
        [
          item.row,
          item.externalKey ?? '',
          item.path,
          formatPathLabel(item.path, normalized),
          item.code,
          item.message,
        ]
          .map(csvEscape)
          .join(','),
      );
    }
    downloadTextFile(
      `${datasetId}-import-errors.csv`,
      `${lines.join('\n')}\n`,
      'text/csv;charset=utf-8',
    );
  };

  const exportCurrentVersion = async () => {
    if (!activeVersionId) return;
    setExporting(true);
    setError('');
    try {
      const response = await aiQualityApi.readDatasetVersionCases(
        datasetId,
        activeVersionId,
        { page: 1, pageSize: 500 },
      );
      const rows = Array.isArray(response) ? response : (response?.cases ?? []);
      const content = buildExportFile(rows.map(exportRow), exportFormat);
      const ext = exportFormat === 'jsonl' ? 'jsonl' : exportFormat;
      downloadTextFile(
        `${datasetId}-${activeVersionId}.${ext}`,
        content,
        exportFormat === 'json'
          ? 'application/json;charset=utf-8'
          : exportFormat === 'csv'
            ? 'text/csv;charset=utf-8'
            : 'application/x-ndjson;charset=utf-8',
      );
    } catch (err) {
      setError(errorMessage(err, '导出失败'));
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="rounded-xl border border-gray-100 bg-white p-4 dark:border-white/10 dark:bg-gray-900">
      <h3 className="mb-2 text-sm font-semibold">导入与导出</h3>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-gray-500">模板：</span>
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            downloadTextFile(
              'dataset-template.jsonl',
              buildCaseTemplate(schema),
              'application/x-ndjson;charset=utf-8',
            )
          }
        >
          下载 JSONL 模板
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            downloadTextFile(
              'dataset-template.csv',
              buildCsvTemplate(schema),
              'text/csv;charset=utf-8',
            )
          }
        >
          下载 CSV 模板
        </Button>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
        <span className="text-gray-500">当前版本快照：</span>
        <select
          aria-label="导出格式"
          className="rounded-lg border px-2 py-1 text-xs dark:border-white/10 dark:bg-gray-800"
          value={exportFormat}
          onChange={(e) =>
            setExportFormat(e.target.value as 'jsonl' | 'json' | 'csv')
          }
        >
          <option value="jsonl">JSONL</option>
          <option value="json">JSON</option>
          <option value="csv">CSV</option>
        </select>
        <Button
          size="sm"
          variant="outline"
          disabled={!activeVersionId || exporting}
          onClick={() => void exportCurrentVersion()}
        >
          {exporting ? '导出中…' : '导出当前版本'}
        </Button>
        {!activeVersionId ? (
          <span className="text-gray-400">尚无激活版本可导出</span>
        ) : null}
      </div>

      {error ? (
        <div className="mt-2 text-xs text-red-600 dark:text-red-300">
          {error}
        </div>
      ) : null}

      {!writable ? (
        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          {readOnlyReason ?? '当前数据集只读，无法导入用例'}
        </div>
      ) : (
        <div className="mt-3 space-y-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <input
              type="file"
              aria-label="上传导入文件"
              accept=".json,.jsonl,.csv,.txt"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                void readFileContent(file)
                  .then((content) => editText(content, file.name))
                  .catch((err) => setError(errorMessage(err, '文件读取失败')));
              }}
            />
            <span className="text-gray-400">
              支持 CSV / JSONL / JSON；CSV 的 expect/expected/metadata 单元格填
              JSON，tags 用逗号或换行分隔
            </span>
          </div>
          <textarea
            aria-label="导入文本"
            className="h-32 w-full rounded-lg border p-2 font-mono text-xs dark:border-white/10 dark:bg-gray-800"
            placeholder="也可以直接粘贴 JSON / JSONL / CSV 内容"
            value={text}
            onChange={(e) => editText(e.target.value)}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={checking}
              onClick={() => void runPrecheck()}
            >
              {checking ? '预校验中…' : '预校验'}
            </Button>
            {hasErrors ? (
              <Button size="sm" variant="outline" onClick={downloadErrors}>
                下载错误清单
              </Button>
            ) : null}
          </div>

          {localErrors.length > 0 ? (
            <div className="rounded-lg border border-red-200 bg-red-50 p-2 text-xs text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
              <div className="mb-1 font-medium">解析错误</div>
              <ul className="space-y-1">
                {localErrors.map((item, index) => (
                  <li key={`${item.row}-${index}`}>
                    <span>第 {item.row} 行：</span>
                    <span>{item.message}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {preview ? (
            <div className="space-y-2 rounded-lg border p-2 text-xs dark:border-white/10">
              <div className="font-medium text-gray-700 dark:text-gray-200">
                预计新增 {preview.summary.willCreate} 条，预计更新{' '}
                {preview.summary.willUpdate} 条，预计跳过{' '}
                {preview.summary.willSkip} 条；共 {preview.total} 行，有效{' '}
                {preview.validCount} 行
              </div>

              {preview.errors.length > 0 ? (
                <div className="rounded border border-red-200 bg-red-50 p-2 text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
                  <div className="mb-1 font-medium">
                    错误（修正后重新预校验）
                  </div>
                  <ul className="space-y-1">
                    {preview.errors.map((item, index) => (
                      <li key={`${item.row}-${item.path}-${index}`}>
                        <span>第 {item.row} 行 · </span>
                        <span>
                          {formatPathLabel(item.path, normalized)}（{item.path}
                          ）
                        </span>
                        <span>：</span>
                        <span>{item.message}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {preview.warnings.length > 0 ? (
                <div className="rounded border border-amber-200 bg-amber-50 p-2 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                  <div className="mb-1 font-medium">重复与留出集警告</div>
                  <ul className="space-y-1">
                    {preview.warnings.map((item, index) => (
                      <li key={`${item.row}-${item.code}-${index}`}>
                        <span>
                          {item.severity === 'blocking' ? '[阻断] ' : '[警告] '}
                          第 {item.row} 行：
                        </span>
                        <span>{item.message}</span>
                      </li>
                    ))}
                  </ul>
                  {blockingWarnings.length > 0 ? (
                    <label className="mt-2 flex items-center gap-1">
                      <input
                        type="checkbox"
                        aria-label="我已确认重复与留出集警告"
                        checked={acknowledgeBlocking}
                        onChange={(e) =>
                          setAcknowledgeBlocking(e.target.checked)
                        }
                      />
                      我已确认重复与留出集警告，仍要继续导入
                    </label>
                  ) : null}
                </div>
              ) : null}

              {importError ? (
                <div className="text-red-600 dark:text-red-300">
                  导入失败：{importError}
                </div>
              ) : null}
              {importMessage ? (
                <div className="text-green-700 dark:text-green-300">
                  {importMessage}
                </div>
              ) : null}

              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  disabled={!canConfirm}
                  onClick={() => void confirmImport()}
                >
                  {importing
                    ? '导入中…'
                    : importError
                      ? '重试导入'
                      : '确认导入'}
                </Button>
                {!canConfirm && blockingWarnings.length > 0 ? (
                  <span className="text-amber-700 dark:text-amber-300">
                    请先勾选确认留出集/重复警告
                  </span>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
