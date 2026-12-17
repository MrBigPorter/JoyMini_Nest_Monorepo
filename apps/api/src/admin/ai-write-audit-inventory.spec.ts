import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';

/**
 * AI 写接口审计覆盖清单（8.1）。
 *
 * 逐文件扫描 AI 相关 controller 的 Post/Patch/Delete/Put handler：
 * - 有 `@Audit` 的视为已覆盖；
 * - 没有 `@Audit` 的必须登记在下面的豁免表里（服务层已写审计，或只读/无状态）；
 * - 既没有标注也没有登记的，测试失败并打印清单，保证新增写接口不会静默漏审计。
 */
const AI_CONTROLLER_DIRS = [
  'ai-analysis',
  'ai-eval',
  'ai-feedback',
  'ai-memory',
  'ai-prompt',
  'ai-security',
  'chat',
  'flow-versioning',
  'intent-examples',
  'kb-generation',
  'queue',
  'rag',
  'support-channel',
];

/**
 * 没有 `@Audit` 但不算缺口的写方法，每条都要写清理由。
 * key 格式：`<ControllerClass>.<method>`。
 */
const EXEMPT_WRITE_METHODS: Record<string, string> = {
  'AiAnalysisController.updateCluster': 'service 内 auditSafely 写 update-status/assign-owner/set-fix-type',
  'AiAnalysisController.clusterRegression': 'service 内 auditSafely 写 create-regression',
  'AiAnalysisController.ackAlert': 'service 内 auditSafely 写 ack',
  'AiEvalController.judge': '无状态判分，不落库',
  'AiEvalController.deleteDataset': 'service 内 audit.recordTx 写 EVAL_DATASET_DELETE',
  'AiEvalController.precheckImport': '只读导入预校验，不写库不写审计',
  'AiEvalController.userSimulatorNext': '无状态用户模拟器调用，不落库',
  'AiPromptController.runTest': '无状态 Prompt 试跑，不落库',
  'AiPromptController.previewConfig': '无状态校验与 Prompt 组装预览，不落库',
  'AdminChatController.getUploadToken': '只签发上传凭证，不写业务状态',
  'IntentExamplesController.testClassification': '无状态分类试跑，不落库',
  'RagController.judge': '无状态 LLM 判分，不落库',
  'RagController.search': '只读检索，不写状态',
};

interface WriteMethod {
  controller: string;
  method: string;
  file: string;
  line: number;
}

const HTTP_WRITE_DECORATORS = new Set(['Post', 'Patch', 'Delete', 'Put']);

function decoratorName(decorator: ts.Decorator): string | null {
  const expression = decorator.expression;
  if (ts.isCallExpression(expression)) {
    return expression.expression.getText();
  }
  return expression.getText();
}

function decoratorsOf(node: ts.Node): readonly ts.Decorator[] {
  if (ts.canHaveDecorators(node)) {
    return ts.getDecorators(node) ?? [];
  }
  return (node as { decorators?: readonly ts.Decorator[] }).decorators ?? [];
}

function listControllerFiles(): string[] {
  const files: string[] = [];
  for (const dir of AI_CONTROLLER_DIRS) {
    const absolute = path.resolve(__dirname, dir);
    if (!fs.existsSync(absolute)) continue;
    for (const entry of fs.readdirSync(absolute)) {
      if (entry.endsWith('.controller.ts')) {
        files.push(path.join(absolute, entry));
      }
    }
  }
  return files;
}

function collectWriteMethods(file: string): {
  audited: WriteMethod[];
  unaudited: WriteMethod[];
} {
  const source = fs.readFileSync(file, 'utf8');
  const sourceFile = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  const relPath = path.relative(path.resolve(__dirname), file);
  const audited: WriteMethod[] = [];
  const unaudited: WriteMethod[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isMethodDeclaration(node) && node.name) {
      const names = decoratorsOf(node)
        .map(decoratorName)
        .filter((name): name is string => Boolean(name));
      const isWrite = names.some((name) => HTTP_WRITE_DECORATORS.has(name));
      if (isWrite) {
        const cls = node.parent;
        const controller =
          ts.isClassDeclaration(cls) && cls.name
            ? cls.name.getText(sourceFile)
            : path.basename(file, '.controller.ts');
        const entry: WriteMethod = {
          controller,
          method: node.name.getText(sourceFile),
          file: relPath,
          line: sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1,
        };
        if (names.includes('Audit')) {
          audited.push(entry);
        } else {
          unaudited.push(entry);
        }
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return { audited, unaudited };
}

describe('AI 写接口审计覆盖清单', () => {
  const scanned = listControllerFiles();
  const results = scanned.map((file) => ({ file, ...collectWriteMethods(file) }));
  const audited = results.flatMap((r) => r.audited);
  const unaudited = results.flatMap((r) => r.unaudited);

  it('扫描到 AI 写接口（防止目录改名后清单空转）', () => {
    expect(scanned.length).toBeGreaterThan(0);
    expect(audited.length + unaudited.length).toBeGreaterThan(0);
  });

  it('零个未审计也未登记的 AI 写接口', () => {
    const missing = unaudited
      .filter(
        (entry) =>
          !EXEMPT_WRITE_METHODS[`${entry.controller}.${entry.method}`],
      )
      .map(
        (entry) =>
          `${entry.file}:${entry.line} ${entry.controller}.${entry.method}`,
      );

    expect(missing).toEqual([]);
  });

  it('豁免表没有过期条目', () => {
    const known = new Set(
      unaudited.map((entry) => `${entry.controller}.${entry.method}`),
    );
    const stale = Object.keys(EXEMPT_WRITE_METHODS).filter(
      (key) => !known.has(key),
    );

    expect(stale).toEqual([]);
  });
});
