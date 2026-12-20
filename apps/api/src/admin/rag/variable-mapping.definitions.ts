/**
 * 变量映射定义（Variable Mapping）。
 *
 * 映射声明「模板变量 ← 来源对象.字段」，判官输入按声明顺序装配。
 * 内置 `judge-input-v5` 必须与 `buildV5Input` 逐字节等价：
 * QUESTION ← case.question、ANSWER ← result.answer、
 * EXPECTED_ANSWER ← case.expectedAnswer。
 * 内置 `judge-input-v6` 增加带角色的证据来源：
 * REFERENCE_SOURCES ← result.referenceSources（golden chunk）、
 * CITED_SOURCES ← result.citedSources（回答实际引用 chunk）。
 * 内置 `judge-input-v7` 与 v6 的变量和取值完全相同，供知识库权威口径的
 * correctness-v3 使用；版本号独立，旧运行仍钉住 v6。
 * 内置 `judge-input-v8` 配合 correctness-v4：REQUIRED_FACTS ← case.requiredFacts
 * 取代 EXPECTED_ANSWER，证据角色与 v6/v7 相同；版本号独立，旧映射不变。
 * 内置 `judge-input-v9` 配合 correctness-v5：变量来源与 v8 相同，
 * REQUIRED_FACTS 逐条渲染 `essentiality` 并按 must_have/supporting 分组。
 *
 * 版本内容不可变：调整映射 = 追加新版本 + 切激活指针。
 */

export const BUILTIN_JUDGE_INPUT_MAPPING_KEY = 'judge-input-v5';
export const BUILTIN_JUDGE_INPUT_MAPPING_VERSION = 1;
export const BUILTIN_JUDGE_INPUT_MAPPING_V6_KEY = 'judge-input-v6';
export const BUILTIN_JUDGE_INPUT_MAPPING_V6_VERSION = 1;
export const BUILTIN_JUDGE_INPUT_MAPPING_V7_KEY = 'judge-input-v7';
export const BUILTIN_JUDGE_INPUT_MAPPING_V7_VERSION = 1;
export const BUILTIN_JUDGE_INPUT_MAPPING_V8_KEY = 'judge-input-v8';
export const BUILTIN_JUDGE_INPUT_MAPPING_V8_VERSION = 1;
export const BUILTIN_JUDGE_INPUT_MAPPING_V9_KEY = 'judge-input-v9';
export const BUILTIN_JUDGE_INPUT_MAPPING_V9_VERSION = 1;

export type MappingSource = 'case' | 'result';

export interface MappingVariable {
  /** 拼进判官输入的块名，例如 QUESTION。 */
  templateVariable: string;
  /** 取值来源：数据集用例或本次回答结果。 */
  source: MappingSource;
  /** 来源对象上的字段名。 */
  column: string;
  /** 可选：对字段值再做点号路径取值（JSON 字符串会先解析）。 */
  jsonSelector?: string;
  /** 必填变量缺失时显式失败，不静默拼空串。 */
  required: boolean;
}

export interface VariableMappingDefinition {
  variables: MappingVariable[];
  /**
   * 内置 v7 起显式声明判官输入规范版本：v6/v7 变量定义相同，需要身份标记
   * 让持久化后的映射与历史 v6 可区分；v8 起变量集合变化，需显式识别；
   * v9 变量来源同 v8，但 REQUIRED_FACTS 带 essentiality 渲染；
   * 未声明时按 v5 兼容口径解释。
   */
  specVersion?: 'v6' | 'v7' | 'v8' | 'v9';
}

export const BUILTIN_JUDGE_INPUT_MAPPING: VariableMappingDefinition = {
  variables: [
    {
      templateVariable: 'QUESTION',
      source: 'case',
      column: 'question',
      required: true,
    },
    {
      templateVariable: 'ANSWER',
      source: 'result',
      column: 'answer',
      required: true,
    },
    {
      // 负例（n01–n20、rz55–66）没有预期答案；v5 对这类用例回退到
      // 来源判定（v2）。标成可选才能逐字复现 195 条现有输入。
      templateVariable: 'EXPECTED_ANSWER',
      source: 'case',
      column: 'expectedAnswer',
      required: false,
    },
  ],
};

export const BUILTIN_JUDGE_INPUT_MAPPING_V6: VariableMappingDefinition = {
  variables: [
    {
      templateVariable: 'QUESTION',
      source: 'case',
      column: 'question',
      required: true,
    },
    {
      templateVariable: 'ANSWER',
      source: 'result',
      column: 'answer',
      required: true,
    },
    {
      templateVariable: 'EXPECTED_ANSWER',
      source: 'case',
      column: 'expectedAnswer',
      required: true,
    },
    {
      templateVariable: 'REFERENCE_SOURCES',
      source: 'result',
      column: 'referenceSources',
      required: false,
    },
    {
      templateVariable: 'CITED_SOURCES',
      source: 'result',
      column: 'citedSources',
      required: false,
    },
  ],
};

export const BUILTIN_JUDGE_INPUT_MAPPING_V7: VariableMappingDefinition = {
  specVersion: 'v7',
  variables: [
    {
      templateVariable: 'QUESTION',
      source: 'case',
      column: 'question',
      required: true,
    },
    {
      templateVariable: 'ANSWER',
      source: 'result',
      column: 'answer',
      required: true,
    },
    {
      templateVariable: 'EXPECTED_ANSWER',
      source: 'case',
      column: 'expectedAnswer',
      required: true,
    },
    {
      templateVariable: 'REFERENCE_SOURCES',
      source: 'result',
      column: 'referenceSources',
      required: false,
    },
    {
      templateVariable: 'CITED_SOURCES',
      source: 'result',
      column: 'citedSources',
      required: false,
    },
  ],
};

export const BUILTIN_JUDGE_INPUT_MAPPING_V8: VariableMappingDefinition = {
  specVersion: 'v8',
  variables: [
    {
      templateVariable: 'QUESTION',
      source: 'case',
      column: 'question',
      required: true,
    },
    {
      templateVariable: 'ANSWER',
      source: 'result',
      column: 'answer',
      required: true,
    },
    {
      templateVariable: 'REQUIRED_FACTS',
      source: 'case',
      column: 'requiredFacts',
      required: true,
    },
    {
      templateVariable: 'REFERENCE_SOURCES',
      source: 'result',
      column: 'referenceSources',
      required: false,
    },
    {
      templateVariable: 'CITED_SOURCES',
      source: 'result',
      column: 'citedSources',
      required: false,
    },
  ],
};

export const BUILTIN_JUDGE_INPUT_MAPPING_V9: VariableMappingDefinition = {
  specVersion: 'v9',
  variables: [
    {
      templateVariable: 'QUESTION',
      source: 'case',
      column: 'question',
      required: true,
    },
    {
      templateVariable: 'ANSWER',
      source: 'result',
      column: 'answer',
      required: true,
    },
    {
      templateVariable: 'REQUIRED_FACTS',
      source: 'case',
      column: 'requiredFacts',
      required: true,
    },
    {
      templateVariable: 'REFERENCE_SOURCES',
      source: 'result',
      column: 'referenceSources',
      required: false,
    },
    {
      templateVariable: 'CITED_SOURCES',
      source: 'result',
      column: 'citedSources',
      required: false,
    },
  ],
};
