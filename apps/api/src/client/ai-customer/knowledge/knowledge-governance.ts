import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export type GovernanceRule =
  | 'missingMetadata'
  | 'duplicateBusinessKey'
  | 'hardcodedDynamicValue'
  | 'ungroundedLegacyClaim'
  | 'duplicateCanonicalTopic';

export interface KnowledgeDoc {
  path: string;
  content: string;
}

export interface GovernanceExemption {
  path: string;
  rule: GovernanceRule;
  reason: string;
}

export interface GovernanceIssue {
  path: string;
  rule: GovernanceRule;
  message: string;
}

/**
 * P4d 历史遗留豁免：只允许精确 (path, rule) 匹配且必须写清原因。
 * 清理对应历史文档正文后，应同步删除这里的条目。
 */
export const LEGACY_GOVERNANCE_EXEMPTIONS: GovernanceExemption[] = [
  {
    path: 'order/cod-payment.en.md',
    rule: 'hardcodedDynamicValue',
    reason:
      'COD 资格/费用/次数流程尚未实现也未重写，遗留固定金额先在 doc 137 登记待后续 change 清理',
  },
  {
    path: 'order/cod-payment.en.md',
    rule: 'ungroundedLegacyClaim',
    reason:
      'COD 文档仍写 KYC Level 1，待后续小 change 与正文一并清理',
  },
  {
    path: 'order/shipping-policy.en.md',
    rule: 'hardcodedDynamicValue',
    reason:
      '配送时效/运费/快递公司未实现也未重写，遗留固定金额先在 doc 137 登记待后续 change 清理',
  },
  {
    path: 'product/product-authenticity.en.md',
    rule: 'hardcodedDynamicValue',
    reason:
      '商品正品文档仍写 100% 正品与 ₱500 补偿，未纳入 P4c 改写范围，待后续 change 清理',
  },
  {
    path: 'user/account-troubleshooting.en.md',
    rule: 'ungroundedLegacyClaim',
    reason:
      '账户排障文档仍写 KYC Level 1/旧锁定/2FA 等未实现能力，待后续小 change 清理',
  },
  {
    path: 'common/contact-support.en.md',
    rule: 'ungroundedLegacyClaim',
    reason: '客服文档仍写 24/7 在线支持，未核实为已实现承诺，待后续 change 清理',
  },
];

const NON_EXEMPTABLE_RULES: GovernanceRule[] = [
  'missingMetadata',
  'duplicateBusinessKey',
];

const REQUIRED_METADATA_FIELDS = [
  'docId',
  'locale',
  'owner',
  'effectiveDate',
  'truthType',
] as const;

const ALLOWED_TRUTH_TYPES = new Set(['policy', 'faq']);

const HARDCODED_DYNAMIC_VALUE_PATTERNS: RegExp[] = [
  /₱\s?[\d,]+/,
  /\b\d+(?:\.\d+)?%/,
];

const UNGROUNDED_LEGACY_CLAIM_PATTERNS: RegExp[] = [
  /\bKYC Level\b/i,
  /\b24\/7\b/,
];

const CANONICAL_TOPIC_RULES: Array<{
  topic: string;
  canonicalPath: string;
  patterns: RegExp[];
}> = [
  {
    topic: 'coupon-stacking',
    canonicalPath: 'coupon/coupon-rules.en.md',
    patterns: [/^## Stacking Rules$/m, /\|\s*Scenario\s*\|\s*Can Stack\?/],
  },
  {
    topic: 'platform-penalty-ladder',
    canonicalPath: 'common/platform-rules.en.md',
    patterns: [/\|\s*Selling prohibited items\s*\|/],
  },
];

export function parseKnowledgeFrontmatter(
  content: string,
): Record<string, string> {
  const match = content.match(/^---\n([\s\S]*?)\n---/);
  if (!match) {
    return {};
  }
  const fields: Record<string, string> = {};
  for (const line of match[1].split('\n')) {
    const separator = line.indexOf(':');
    if (separator <= 0) {
      continue;
    }
    fields[line.slice(0, separator).trim()] = line
      .slice(separator + 1)
      .trim();
  }
  return fields;
}

function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function isExempt(
  issue: GovernanceIssue,
  exemptions: Set<string>,
): boolean {
  if (NON_EXEMPTABLE_RULES.includes(issue.rule)) {
    return false;
  }
  return exemptions.has(`${issue.path}|${issue.rule}`);
}

export function validateKnowledgeGovernance(
  docs: KnowledgeDoc[],
  exemptions: GovernanceExemption[] = LEGACY_GOVERNANCE_EXEMPTIONS,
): GovernanceIssue[] {
  const issues: GovernanceIssue[] = [];
  const exemptionKeys = new Set(
    exemptions.map((item) => `${item.path}|${item.rule}`),
  );
  const seenBusinessKeys = new Map<string, string>();

  for (const doc of docs) {
    const path = doc.path.split(sep).join('/');
    const meta = parseKnowledgeFrontmatter(doc.content);
    const missingFields: string[] = [];

    for (const field of REQUIRED_METADATA_FIELDS) {
      if (!meta[field]?.trim()) {
        missingFields.push(field);
      }
    }
    if (meta.effectiveDate && !isValidDate(meta.effectiveDate)) {
      issues.push({
        path,
        rule: 'missingMetadata',
        message: `effectiveDate must be YYYY-MM-DD, got "${meta.effectiveDate}"`,
      });
    }
    if (meta.truthType && !ALLOWED_TRUTH_TYPES.has(meta.truthType)) {
      issues.push({
        path,
        rule: 'missingMetadata',
        message: `truthType must be policy|faq, got "${meta.truthType}"`,
      });
    }
    if (missingFields.length > 0) {
      issues.push({
        path,
        rule: 'missingMetadata',
        message: `missing frontmatter fields: ${missingFields.join(', ')}`,
      });
    }

    if (meta.docId && meta.locale) {
      const businessKey = `${meta.docId}::${meta.locale}`;
      const previous = seenBusinessKeys.get(businessKey);
      if (previous) {
        issues.push({
          path,
          rule: 'duplicateBusinessKey',
          message: `docId+locale ${businessKey} already used by ${previous}`,
        });
      } else {
        seenBusinessKeys.set(businessKey, path);
      }
    }

    for (const pattern of HARDCODED_DYNAMIC_VALUE_PATTERNS) {
      if (pattern.test(doc.content)) {
        issues.push({
          path,
          rule: 'hardcodedDynamicValue',
          message: `hardcoded configurable value matched ${pattern}`,
        });
        break;
      }
    }

    for (const pattern of UNGROUNDED_LEGACY_CLAIM_PATTERNS) {
      if (pattern.test(doc.content)) {
        issues.push({
          path,
          rule: 'ungroundedLegacyClaim',
          message: `ungrounded legacy claim matched ${pattern}`,
        });
        break;
      }
    }

    for (const topic of CANONICAL_TOPIC_RULES) {
      if (path === topic.canonicalPath) {
        continue;
      }
      const duplicate = topic.patterns.find((pattern) =>
        pattern.test(doc.content),
      );
      if (duplicate) {
        issues.push({
          path,
          rule: 'duplicateCanonicalTopic',
          message: `${topic.topic} belongs to ${topic.canonicalPath}; matched ${duplicate}`,
        });
      }
    }
  }

  return issues.filter((issue) => !isExempt(issue, exemptionKeys));
}

export function collectKnowledgeDocs(rootDir: string): KnowledgeDoc[] {
  const out: KnowledgeDoc[] = [];
  const walk = (dir: string): void => {
    if (!existsSync(dir)) {
      return;
    }
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('_') || entry.name.startsWith('.')) {
        continue;
      }
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith('.md')) {
        out.push({
          path: relative(rootDir, full).split(sep).join('/'),
          content: readFileSync(full, 'utf8'),
        });
      }
    }
  };
  walk(rootDir);
  return out.sort((a, b) => a.path.localeCompare(b.path));
}
