import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '@api/common/prisma/prisma.service';
import { isPrismaUniqueConstraintError } from '@api/common/prisma/prisma-error';
import { WriteEvalScoreDto } from './dto/eval-config.dto';

type ScoreRow = {
  id: string;
  runId: string;
  caseId: string;
  evaluatorVersionId: string;
  ruleId: string | null;
  assignmentId: string | null;
  scoreType: string;
  value: number | null;
  booleanValue: boolean | null;
  category: string | null;
  reason: string;
  rawOutput: string | null;
};

/**
 * 判官分数写入服务。
 *
 * 唯一键 `(runId, caseId, evaluatorVersionId, assignmentKey)`：同一指派只允许一条记录；
 * 历史单判官行为空指派（`assignmentKey = ''`）。重复写入幂等返回已有行；
 * 内容不同则拒绝，绝不覆盖已存结果。
 */
@Injectable()
export class EvalScoreService {
  constructor(private readonly prisma: PrismaService) {}

  async listByRun(runId: string) {
    return this.prisma.evalScore.findMany({
      where: { runId },
      orderBy: { createdAt: 'asc' },
    });
  }

  /**
   * 一致率计算专用读取：附带判官版本的输出定义（数值精度来源）。
   * 结果按用例分组后比较，不参与任何 verdict/accuracy 计算。
   */
  async listForAgreement(runId: string) {
    return this.prisma.evalScore.findMany({
      where: { runId },
      select: {
        caseId: true,
        evaluatorVersionId: true,
        scoreType: true,
        value: true,
        booleanValue: true,
        category: true,
        evaluatorVersion: { select: { outputDefinition: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  async write(dto: WriteEvalScoreDto) {
    this.assertScoreShape(dto);
    await this.assertRefsExist(dto);

    const where = {
      eval_scores_run_case_version_assignment_key: {
        runId: dto.runId,
        caseId: dto.caseId,
        evaluatorVersionId: dto.evaluatorVersionId,
        assignmentKey: dto.assignmentId ?? '',
      },
    };
    const existing = await this.prisma.evalScore.findUnique({ where });
    if (existing) {
      return this.reconcile(existing, dto);
    }

    try {
      const created = await this.prisma.evalScore.create({
        data: {
          runId: dto.runId,
          caseId: dto.caseId,
          evaluatorVersionId: dto.evaluatorVersionId,
          ruleId: dto.ruleId ?? null,
          assignmentId: dto.assignmentId ?? null,
          assignmentKey: dto.assignmentId ?? '',
          scoreType: dto.scoreType,
          value: dto.value ?? null,
          booleanValue: dto.booleanValue ?? null,
          category: dto.category ?? null,
          reason: dto.reason ?? '',
          rawOutput: dto.rawOutput ?? null,
        },
      });
      return { score: created, created: true };
    } catch (error) {
      // 并发下另一个请求先写入：回读后按同一套幂等规则比较。
      if (!isPrismaUniqueConstraintError(error)) throw error;
      const raced = await this.prisma.evalScore.findUnique({ where });
      if (!raced) throw error;
      return this.reconcile(raced, dto);
    }
  }

  private reconcile(existing: ScoreRow, dto: WriteEvalScoreDto) {
    const same =
      existing.scoreType === dto.scoreType &&
      existing.value === (dto.value ?? null) &&
      existing.booleanValue === (dto.booleanValue ?? null) &&
      existing.category === (dto.category ?? null) &&
      existing.reason === (dto.reason ?? '') &&
      existing.rawOutput === (dto.rawOutput ?? null) &&
      existing.ruleId === (dto.ruleId ?? null) &&
      existing.assignmentId === (dto.assignmentId ?? null);

    if (!same) {
      throw new BadRequestException(
        '同一运行、用例与判官版本已存在不同分数，拒绝覆盖；如需重判请使用新的判官版本',
      );
    }
    return { score: existing, created: false };
  }

  private assertScoreShape(dto: WriteEvalScoreDto): void {
    if (dto.scoreType === 'BOOLEAN' && typeof dto.booleanValue !== 'boolean') {
      throw new BadRequestException('BOOLEAN 分数必须提供 booleanValue');
    }
    if (
      dto.scoreType === 'NUMERIC' &&
      (typeof dto.value !== 'number' || !Number.isFinite(dto.value))
    ) {
      throw new BadRequestException('NUMERIC 分数必须提供有限数值 value');
    }
    if (dto.scoreType === 'CATEGORICAL' && !dto.category) {
      throw new BadRequestException('CATEGORICAL 分数必须提供 category');
    }
  }

  private async assertRefsExist(dto: WriteEvalScoreDto): Promise<void> {
    const [run, evalCase, version] = await Promise.all([
      this.prisma.aiEvalRun.findUnique({
        where: { id: dto.runId },
        select: { id: true },
      }),
      this.prisma.aiEvalCase.findUnique({
        where: { id: dto.caseId },
        select: { id: true },
      }),
      this.prisma.evalEvaluatorVersion.findUnique({
        where: { id: dto.evaluatorVersionId },
        select: { id: true },
      }),
    ]);
    if (!run) throw new NotFoundException('评测运行不存在');
    if (!evalCase) throw new NotFoundException('评测用例不存在');
    if (!version) throw new NotFoundException('判官版本不存在');
  }
}
