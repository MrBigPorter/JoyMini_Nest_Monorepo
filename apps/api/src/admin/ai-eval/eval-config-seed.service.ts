import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { isPrismaUniqueConstraintError } from '@api/common/prisma/prisma-error';
import {
  BUILTIN_EVALUATORS,
  type BuiltinEvaluatorDefinition,
} from '@api/admin/rag/judge-prompts';
import {
  BUILTIN_JUDGE_INPUT_MAPPING,
  BUILTIN_JUDGE_INPUT_MAPPING_KEY,
  BUILTIN_JUDGE_INPUT_MAPPING_V6,
  BUILTIN_JUDGE_INPUT_MAPPING_V6_KEY,
  BUILTIN_JUDGE_INPUT_MAPPING_V7,
  BUILTIN_JUDGE_INPUT_MAPPING_V7_KEY,
  BUILTIN_JUDGE_INPUT_MAPPING_V8,
  BUILTIN_JUDGE_INPUT_MAPPING_V8_KEY,
  BUILTIN_JUDGE_INPUT_MAPPING_V9,
  BUILTIN_JUDGE_INPUT_MAPPING_V9_KEY,
} from '@api/admin/rag/variable-mapping.definitions';
import { EvalVariableMappingService } from './eval-variable-mapping.service';

export interface SeedVersionDrift {
  key: string;
  version: number;
  expectedHash: string;
  actualHash: string;
}

export interface SeedReport {
  evaluators: number;
  createdVersions: number;
  reusedVersions: number;
  /** 库中已有内置版本内容与代码常量不一致；按不可变契约只报告、不覆盖。 */
  driftedVersions: SeedVersionDrift[];
}

/**
 * 内置判官种子。
 *
 * 设计要点：
 * - 按 `(key, version)` 幂等：重复执行、多实例并发都不产生重复实体或版本。
 * - 版本内容不可变：已存在的版本永远不覆盖（包括启动与修复入口）；
 *   若库中 prompt hash 与当前常量不一致，只记 WARN 并在报告里列出漂移，
 *   由开发者按新版本号追加内容，不原地修改历史版本。
 * - 启动时执行，失败只记 ERROR，不阻塞应用；管理端修复入口可手动重试。
 */
@Injectable()
export class EvalConfigSeedService implements OnApplicationBootstrap {
  private readonly logger = new Logger(EvalConfigSeedService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly variableMappingService: EvalVariableMappingService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const report = await this.seedBuiltinEvaluators();
      if (report.createdVersions > 0) {
        this.logger.log(
          `内置判官种子完成：${report.evaluators} 个 evaluator，新建 ${report.createdVersions} 个版本`,
        );
      }
      await this.seedBuiltinVariableMapping();
    } catch (error) {
      // DB 未就绪或并发冲突时不能拖垮启动；下次启动/修复入口会重试。
      this.logger.error(
        `内置判官种子失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** 幂等写入内置判官输入变量映射 `judge-input-v5` / `v6` / `v7` / `v8` / `v9`。 */
  async seedBuiltinVariableMapping(
    options: { activate?: boolean } = {},
  ): Promise<{ created: boolean }> {
    const v5 = await this.variableMappingService.ensureBuiltin(
      BUILTIN_JUDGE_INPUT_MAPPING_KEY,
      BUILTIN_JUDGE_INPUT_MAPPING,
      options,
    );
    const v6 = await this.variableMappingService.ensureBuiltin(
      BUILTIN_JUDGE_INPUT_MAPPING_V6_KEY,
      BUILTIN_JUDGE_INPUT_MAPPING_V6,
      options,
    );
    const v7 = await this.variableMappingService.ensureBuiltin(
      BUILTIN_JUDGE_INPUT_MAPPING_V7_KEY,
      BUILTIN_JUDGE_INPUT_MAPPING_V7,
      options,
    );
    const v8 = await this.variableMappingService.ensureBuiltin(
      BUILTIN_JUDGE_INPUT_MAPPING_V8_KEY,
      BUILTIN_JUDGE_INPUT_MAPPING_V8,
      options,
    );
    const v9 = await this.variableMappingService.ensureBuiltin(
      BUILTIN_JUDGE_INPUT_MAPPING_V9_KEY,
      BUILTIN_JUDGE_INPUT_MAPPING_V9,
      options,
    );
    return {
      created: v5.created || v6.created || v7.created || v8.created || v9.created,
    };
  }

  /** 幂等写入全部内置判官，返回本次实际新建的版本数。 */
  async seedBuiltinEvaluators(
    options: { activate?: boolean } = {},
  ): Promise<SeedReport> {
    let createdVersions = 0;
    let reusedVersions = 0;
    const driftedVersions: SeedVersionDrift[] = [];
    const groups = new Map<string, BuiltinEvaluatorDefinition[]>();
    for (const definition of BUILTIN_EVALUATORS) {
      const list = groups.get(definition.key) ?? [];
      list.push(definition);
      groups.set(definition.key, list);
    }

    for (const definitions of groups.values()) {
      // 同一 key 的多个内置版本必须成组处理：空库首次预置应激活最新版本，
      // 但已有 evaluator 的库不能静默改写它当前的激活指针。
      const { evaluator, created: createdEvaluator } =
        await this.ensureEvaluator(definitions[0]);
      let defaultVersionId: string | null = null;
      let defaultVersion = -1;
      for (const definition of definitions) {
        const { version, created, drift } = await this.ensureVersion(
          evaluator.id,
          definition,
        );
        createdVersions += created ? 1 : 0;
        reusedVersions += created ? 0 : 1;
        if (drift) driftedVersions.push(drift);
        if (definition.version > defaultVersion) {
          defaultVersion = definition.version;
          defaultVersionId = version.id;
        }
      }

      if (!defaultVersionId) continue;
      const shouldActivate =
        options.activate === true ||
        (createdEvaluator && evaluator.activeVersionId === null);
      if (shouldActivate && evaluator.activeVersionId !== defaultVersionId) {
        await this.prisma.evalEvaluator.update({
          where: { id: evaluator.id },
          data: { activeVersionId: defaultVersionId },
        });
      }
    }

    return {
      evaluators: groups.size,
      createdVersions,
      reusedVersions,
      driftedVersions,
    };
  }

  private async ensureEvaluator(definition: BuiltinEvaluatorDefinition) {
    const existing = await this.prisma.evalEvaluator.findUnique({
      where: { key: definition.key },
    });
    if (existing) return { evaluator: existing, created: false };

    try {
      const evaluator = await this.prisma.evalEvaluator.create({
        data: {
          key: definition.key,
          name: definition.name,
          description: definition.description,
          source: 'BUILTIN',
        },
      });
      return { evaluator, created: true };
    } catch (error) {
      // 并发下另一个实例先插入：回读唯一键即可。
      if (!isPrismaUniqueConstraintError(error)) throw error;
      const raced = await this.prisma.evalEvaluator.findUnique({
        where: { key: definition.key },
      });
      if (!raced) throw error;
      return { evaluator: raced, created: false };
    }
  }

  private async ensureVersion(
    evaluatorId: string,
    definition: BuiltinEvaluatorDefinition,
  ) {
    const existing = await this.prisma.evalEvaluatorVersion.findUnique({
      where: {
        evaluatorId_version: { evaluatorId, version: definition.version },
      },
    });
    if (existing) {
      if (existing.promptHash !== definition.promptHash) {
        const drift: SeedVersionDrift = {
          key: definition.key,
          version: definition.version,
          expectedHash: definition.promptHash,
          actualHash: existing.promptHash,
        };
        this.logger.warn(
          `内置判官 ${definition.key} v${definition.version} 的 promptHash 与代码常量不一致：` +
            '按不可变契约不覆盖已有版本；请提升版本号追加新版本，而非修改旧文本',
        );
        return { version: existing, created: false, drift };
      }
      return { version: existing, created: false };
    }

    try {
      const version = await this.prisma.evalEvaluatorVersion.create({
        data: {
          evaluatorId,
          version: definition.version,
          promptTemplate: definition.promptTemplate,
          promptHash: definition.promptHash,
          model: definition.model,
          vendor: definition.vendor,
          modelParams: definition.modelParams as Prisma.InputJsonValue,
          outputDefinition:
            definition.outputDefinition as unknown as Prisma.InputJsonValue,
          variableMapping:
            definition.variableMapping as unknown as Prisma.InputJsonValue,
        },
      });
      return { version, created: true };
    } catch (error) {
      if (!isPrismaUniqueConstraintError(error)) throw error;
      const raced = await this.prisma.evalEvaluatorVersion.findUnique({
        where: {
          evaluatorId_version: { evaluatorId, version: definition.version },
        },
      });
      if (!raced) throw error;
      return { version: raced, created: false };
    }
  }
}
