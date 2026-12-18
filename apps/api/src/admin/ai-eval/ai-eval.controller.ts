import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Query,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role, AUDIT_ACTION, AUDIT_MODULE } from '@lucky/shared';
import { Audit } from '@api/common/audit/audit.decorator';
import { getAiConfig } from '@api/admin/ai-config/ai-config.runtime';
import { AdminJwtAuthGuard } from '../auth/admin-jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { AiEvalJudgeService } from './ai-eval-judge.service';
import { AiEvalUserSimulatorService } from './ai-eval-user-simulator.service';
import { UserSimulatorNextDto } from './dto/user-simulator.dto';
import { KbRegressionTriggerService } from './kb-regression-trigger.service';
import { RealIP } from '@api/common/decorators/real-ip.decorator';
import { AiEvalJudgeAttemptService } from './ai-eval-judge-attempt.service';
import { JudgeTaskDto } from './dto/judge-task.dto';
import { JudgeAttemptQueryDto } from './dto/judge-attempt.dto';
import { AiEvalDatasetService } from './ai-eval-dataset.service';
import {
  AddEvalCasesDto,
  CloneEvalDatasetDto,
  CreateEvalDatasetDto,
  EvalCaseMutationQueryDto,
  EvalDatasetQueryDto,
  StartEvalRunDto,
  UpdateEvalCaseDto,
  UpdateEvalDatasetDto,
  UpdateEvalDatasetMetadataDto,
} from './dto/eval-dataset.dto';
import {
  ImportEvalCasesDto,
  PrecheckEvalDatasetDto,
} from './dto/eval-import.dto';
import {
  CreateExternalRunDto,
  IngestExternalResultsDto,
} from './dto/external-eval.dto';
import { SetReleaseGateModeDto } from './dto/release-gate-mode.dto';
import {
  EvalCaseHistoryQueryDto,
  EvalPageQueryDto,
  EvalRunDiffQueryDto,
} from './dto/eval-run.dto';
import {
  CurrentRole,
  CurrentUserId,
} from '@api/common/decorators/user.decorator';
import { redactSensitiveFields } from '@api/common/utils/data-masking';

@ApiTags('Admin AI Eval')
@Controller('admin/ai-eval')
@UseGuards(AdminJwtAuthGuard, RolesGuard)
export class AiEvalController {
  constructor(
    private readonly judgeService: AiEvalJudgeService,
    private readonly datasetService: AiEvalDatasetService,
    private readonly attemptService: AiEvalJudgeAttemptService,
    private readonly triggerService: KbRegressionTriggerService,
    private readonly userSimulatorService: AiEvalUserSimulatorService,
  ) {}

  /**
   * 仅评测环境启用（配置中心优先，env 兜底）：
   * - 配置中心显式开启，或
   * - AI_EVAL_ENABLED=true，或
   * - NODE_ENV=development（本地评测）
   * 生产默认关闭，避免暴露判分入口。
   */
  private assertEnabled(): void {
    if (getAiConfig('switches.evalEnabled') !== true) {
      throw new ForbiddenException('AI eval is disabled');
    }
  }

  /** 知识库回归状态：当前语料 vs 上次全量运行快照（实时计算）。 */
  @Get('kb-regression/status')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: '知识库回归状态（当前语料 vs 上次全量）' })
  async getKbRegressionStatus() {
    this.assertEnabled();
    return this.datasetService.getKbRegressionStatus();
  }

  /** 一键触发的开关状态与最近记录（只读）。 */
  @Get('kb-regression/trigger')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: '知识库回归触发状态与历史' })
  async getKbRegressionTrigger() {
    this.assertEnabled();
    return this.triggerService.summary();
  }

  /**
   * 一键触发子集回归。
   * 运行参数全部由服务端派生，请求体不参与计算。
   */
  @Post('kb-regression/trigger')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @HttpCode(HttpStatus.ACCEPTED)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.EVAL_RUN,
  })
  @ApiOperation({ summary: '触发一次知识库子集回归' })
  async triggerKbRegression(
    @CurrentUserId() adminId: string,
    @RealIP() requestIp?: string,
  ) {
    this.assertEnabled();
    return this.triggerService.trigger({ adminId, requestIp });
  }

  @Get('datasets')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: '评测集列表' })
  async listDatasets() {
    return this.datasetService.listDatasets();
  }

  @Post('datasets')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.EVAL_DATASET_CREATE,
    targetParam: 'name',
  })
  @ApiOperation({ summary: '创建评测集' })
  async createDataset(
    @Body() dto: CreateEvalDatasetDto,
    @CurrentUserId() adminId: string,
  ) {
    this.assertEnabled();
    return this.datasetService.createDataset({ ...dto, createdBy: adminId });
  }

  @Get('datasets/:id')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: '评测集详情' })
  async getDataset(
    @Param('id') id: string,
    @Query() query: EvalDatasetQueryDto,
    @CurrentRole() role: string | null,
  ) {
    const dataset = await this.datasetService.getDataset(id, {
      page: query.page,
      pageSize: query.pageSize,
      includeDeleted: query.includeDeleted === 'true',
    });
    return redactSensitiveFields(dataset, role, [
      'cases.question',
      'cases.answer',
      'cases.expected',
      'cases.expectedAnswer',
      'cases.requiredFacts',
      'cases.expect',
    ]);
  }

  @Patch('datasets/:id')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.EVAL_DATASET_UPDATE,
    targetParam: 'id',
  })
  @ApiOperation({ summary: '更新评测集 schema/描述（只影响后续写入）' })
  async updateDataset(
    @Param('id') id: string,
    @Body() dto: UpdateEvalDatasetDto,
  ) {
    this.assertEnabled();
    return this.datasetService.updateDataset(id, dto);
  }

  @Patch('datasets/:id/metadata')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.EVAL_DATASET_UPDATE,
    targetParam: 'id',
    reasonParam: 'reason',
  })
  @ApiOperation({ summary: '更新数据集治理元数据（用途/状态/负责人/冻结）' })
  async updateDatasetMetadata(
    @Param('id') id: string,
    @Body() dto: UpdateEvalDatasetMetadataDto,
    @CurrentUserId() adminId: string,
  ) {
    this.assertEnabled();
    return this.datasetService.updateDatasetMetadata(
      id,
      dto as unknown as Record<string, unknown>,
      adminId,
    );
  }

  @Post('datasets/:id/clone')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.EVAL_DATASET_CREATE,
    targetParam: 'id',
  })
  @ApiOperation({ summary: '克隆数据集为新的可写数据集' })
  async cloneDataset(
    @Param('id') id: string,
    @Body() dto: CloneEvalDatasetDto,
    @CurrentUserId() adminId: string,
  ) {
    this.assertEnabled();
    return this.datasetService.cloneDataset(id, {
      ...dto,
      createdBy: adminId,
    });
  }

  @Delete('datasets/:id')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @ApiOperation({ summary: '软删除评测集（受保护集拒绝；重复删除幂等）' })
  async deleteDataset(
    @Param('id') id: string,
    @Query() query: EvalCaseMutationQueryDto,
    @CurrentUserId() adminId: string,
  ) {
    this.assertEnabled();
    return this.datasetService.deleteDataset(id, adminId, query.reason);
  }

  @Post('datasets/:id/cases')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.EVAL_DATASET_UPDATE,
    targetParam: 'id',
  })
  @ApiOperation({ summary: '批量添加评测用例' })
  async addCases(@Param('id') id: string, @Body() dto: AddEvalCasesDto) {
    this.assertEnabled();
    return this.datasetService.addCases(id, dto);
  }

  @Post('datasets/:id/import')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.EVAL_DATASET_IMPORT,
    targetParam: 'id',
  })
  @ApiOperation({ summary: '幂等导入评测用例（按 externalKey 去重）' })
  async importCases(@Param('id') id: string, @Body() dto: ImportEvalCasesDto) {
    this.assertEnabled();
    return this.datasetService.importCases(id, dto);
  }

  @Post('datasets/:id/precheck')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @ApiOperation({
    summary: '导入预校验（只读，不写库不写审计，返回错误与新增/更新/跳过预估）',
  })
  async precheckImport(
    @Param('id') id: string,
    @Body() dto: PrecheckEvalDatasetDto,
  ) {
    this.assertEnabled();
    return this.datasetService.precheckImport(id, dto.rows, {
      sourceFormat: dto.sourceFormat,
      allowHoldoutLeak: dto.allowHoldoutLeak,
    });
  }

  @Get('datasets/:id/draft-diff')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: '草稿相对激活版本的新增/修改/删除差异' })
  async getDatasetDraftDiff(@Param('id') id: string) {
    this.assertEnabled();
    return this.datasetService.getDatasetDraftDiff(id);
  }

  @Patch('datasets/:id/cases/:caseId')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.EVAL_DATASET_UPDATE,
    targetParam: 'caseId',
    risk: 'high',
  })
  @ApiOperation({ summary: '编辑评测用例（期望答案/要点等）' })
  async updateCase(
    @Param('id') id: string,
    @Param('caseId') caseId: string,
    @Body() dto: UpdateEvalCaseDto,
  ) {
    this.assertEnabled();
    return this.datasetService.updateCase(id, caseId, dto);
  }

  @Delete('datasets/:id/cases/:caseId')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.EVAL_DATASET_UPDATE,
    targetParam: 'caseId',
    risk: 'high',
  })
  @ApiOperation({ summary: '删除评测用例' })
  async deleteCase(
    @Param('id') id: string,
    @Param('caseId') caseId: string,
    @Query() query: EvalCaseMutationQueryDto,
  ) {
    this.assertEnabled();
    return this.datasetService.deleteCase(id, caseId, query.reason);
  }

  @Post('datasets/:id/cases/:caseId/restore')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.EVAL_DATASET_UPDATE,
    targetParam: 'caseId',
    risk: 'high',
  })
  @ApiOperation({ summary: '恢复软删评测用例' })
  async restoreCase(
    @Param('id') id: string,
    @Param('caseId') caseId: string,
    @Query() query: EvalCaseMutationQueryDto,
  ) {
    this.assertEnabled();
    return this.datasetService.restoreCase(id, caseId, query.reason);
  }

  @Get('datasets/:id/cases/:caseId/versions')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: '评测用例版本历史（不可变快照）' })
  async listCaseVersions(
    @Param('id') id: string,
    @Param('caseId') caseId: string,
    @Query() query: EvalPageQueryDto,
    @CurrentRole() role: string | null,
  ) {
    this.assertEnabled();
    const result = await this.datasetService.listCaseVersions(
      id,
      caseId,
      query,
    );
    return redactSensitiveFields(result, role, [
      'versions.question',
      'versions.answer',
      'versions.expected',
      'versions.expectedAnswer',
      'versions.requiredFacts',
      'versions.expect',
    ]);
  }

  @Post('datasets/:id/runs')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.EVAL_RUN,
    targetParam: 'id',
  })
  @ApiOperation({
    summary: '启动一次批量评测（STORED 历史回答 / LIVE 实时跑 AI）',
  })
  async startRun(
    @Param('id') id: string,
    @CurrentUserId() adminId: string,
    @Body() dto: StartEvalRunDto = {},
  ) {
    this.assertEnabled();
    return this.datasetService.startRun(id, adminId, {
      mode: dto.mode,
      baselineRunId: dto.baselineRunId,
    });
  }

  /**
   * 外部（harness）运行：先建 RUNNING 头，再分段写结果。
   * 必须显式 `runs/external`，不能与 `runs/:id` 混用。
   */
  @Post('runs/external')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.EVAL_RUN,
  })
  @ApiOperation({ summary: '创建一次外部评测运行（harness 写入）' })
  async createExternalRun(
    @Body() dto: CreateExternalRunDto,
    @CurrentUserId() adminId: string,
  ) {
    this.assertEnabled();
    return this.datasetService.createExternalRun(dto, adminId);
  }

  @Post('runs/:id/external-results')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.EVAL_RUN,
    targetParam: 'id',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '写入外部评测结果并收尾' })
  async ingestExternalResults(
    @Param('id') id: string,
    @Body() dto: IngestExternalResultsDto,
  ) {
    this.assertEnabled();
    return this.datasetService.ingestExternalResults(id, dto);
  }

  @Post('runs/:id/promote')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.EVAL_PROMOTE,
    targetParam: 'id',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '把一次运行登记为当前评测基线' })
  async promoteRun(@Param('id') id: string, @CurrentUserId() adminId: string) {
    this.assertEnabled();
    return this.datasetService.promoteRun(id, adminId);
  }

  @Post('runs/:id/cancel')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.EVAL_CANCEL,
    targetParam: 'id',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '取消一次运行中的评测' })
  async cancelRun(@Param('id') id: string, @CurrentUserId() adminId: string) {
    // 取消是安全阀：即使功能开关已关闭，也要能停掉已在运行、仍在烧 token 的 run。
    return this.datasetService.cancelRun(id, adminId);
  }

  /** 发布开关：证据不通过时是仅告警（advisory）还是阻断（enforce）。 */
  @Get('release-gate-mode')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @ApiOperation({ summary: '当前发布门禁模式（应用侧开关）' })
  async getReleaseGateMode() {
    return this.datasetService.getReleaseGateMode();
  }

  @Put('release-gate-mode')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.EVAL_SET_RELEASE_GATE_MODE,
    toParam: 'mode',
    risk: 'high',
  })
  @ApiOperation({ summary: '切换发布门禁模式（写审计）' })
  async setReleaseGateMode(
    @Body() dto: SetReleaseGateModeDto,
    @CurrentUserId() adminId: string,
    @RealIP() requestIp?: string,
  ) {
    return this.datasetService.setReleaseGateMode(dto.mode, adminId, requestIp);
  }

  /** 发布证据：逐项校验运行是否可证明「当前语料回归达标」。 */
  @Get('runs/:id/evidence')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: '发布证据（逐项校验）' })
  async getRunEvidence(
    @Param('id') id: string,
    @CurrentRole() role: string | null,
  ) {
    this.assertEnabled();
    return this.datasetService.getRunEvidence(id, role);
  }

  /** 单用例跨运行的判定时间线（回归用例可解释）。 */
  @Get('runs/:id/history')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: '回归用例时间线' })
  async getCaseHistory(
    @Param('id') id: string,
    @Query() query: EvalCaseHistoryQueryDto,
    @CurrentRole() role: string | null,
  ) {
    const history = await this.datasetService.getCaseHistory(id, query.caseId);
    return redactSensitiveFields(history, role, ['case.question']);
  }

  /** 两次运行的描述性差异，不声称统计显著。 */
  @Get('runs/:id/diff')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: '两次运行差异（新增失败/修复/回退/仍失败）' })
  async getRunDiff(
    @Param('id') id: string,
    @Query() query: EvalRunDiffQueryDto,
    @CurrentRole() role: string | null,
  ) {
    const diff = await this.datasetService.getRunDiff(id, {
      baselineRunId: query.baselineRunId,
    });
    return redactSensitiveFields(diff, role, [
      'classes.newFailure.question',
      'classes.fixed.question',
      'classes.regressed.question',
      'classes.stillFailing.question',
    ]);
  }

  /** 判官校准：人工标注与判官结论的一致率与分歧明细（样本 <20 不给百分比）。 */
  @Get('runs/:id/calibration')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: '判官校准（一致率/样本量/分歧明细）' })
  async getRunCalibration(
    @Param('id') id: string,
    @CurrentRole() role: string | null,
  ) {
    const calibration = await this.datasetService.getRunCalibration(id);
    // 同 run 详情口径：判官理由与题目可能带用户原文，VIEWER 只看结论。
    return redactSensitiveFields(calibration, role, [
      'disagreements.question',
      'disagreements.judgeReason',
      'disagreements.humanComment',
    ]);
  }

  /**
   * 会话集口径校准：只采用有运行/用例关联的会话标注。
   * 无运行关联的标注不计入分母，由 `unavailable` 与 note 明示。
   */
  @Get('annotations/calibration')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: '判官校准（会话集口径）' })
  async getConversationCalibration(@CurrentRole() role: string | null) {
    const calibration = await this.datasetService.getConversationCalibration();
    return redactSensitiveFields(calibration, role, [
      'disagreements.question',
      'disagreements.judgeReason',
      'disagreements.humanComment',
    ]);
  }

  /**
   * 样本级校准：按「来源会话 + 轮次」配对同一校准样本上的判官结论与
   * 最新人工标注。不传 runId 时读最近一条已完成的 STORED 判分运行。
   */
  @Get('annotations/calibration/samples')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: '判官校准（校准样本口径）' })
  async getSampleCalibration(
    @CurrentRole() role: string | null,
    @Query('runId') runId?: string,
  ) {
    const calibration = await this.datasetService.getSampleCalibration({
      runId: runId?.trim() || undefined,
    });
    return redactSensitiveFields(calibration, role, [
      'disagreements.question',
      'disagreements.judgeReason',
      'disagreements.humanComment',
    ]);
  }

  /** 判官尝试留痕：原始输出已脱敏，但仍可能含用户原文，不对 VIEWER 开放。 */
  @Get('runs/:id/judge-attempts')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @ApiOperation({ summary: '判官尝试留痕（含脱敏后的原始输出）' })
  async getJudgeAttempts(
    @Param('id') id: string,
    @Query() query: JudgeAttemptQueryDto,
  ) {
    this.assertEnabled();
    return this.attemptService.list(id, query);
  }

  @Get('runs/:id')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: '评测运行结果' })
  async getRun(
    @Param('id') id: string,
    @Query() query: EvalPageQueryDto,
    @CurrentRole() role: string | null,
  ) {
    const run = await this.datasetService.getRun(id, query);
    return redactSensitiveFields(run, role, [
      'results.actualAnswer',
      'results.reason',
      'results.case.question',
      'results.case.answer',
      'results.case.expected',
      'results.case.expect',
    ]);
  }

  @Post('judge')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '任务成功率判分（不同厂商 judge，仅评测环境）' })
  async judge(@Body() dto: JudgeTaskDto) {
    this.assertEnabled();
    return this.judgeService.judge({
      question: dto.question,
      answer: dto.answer,
      expectTask: dto.expectTask,
      pendingConfirm: dto.pendingConfirm,
    });
  }

  @Post('user-simulator/next')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '评测用户模拟器下一句回复（仅评测环境）' })
  async userSimulatorNext(@Body() dto: UserSimulatorNextDto) {
    this.assertEnabled();
    return this.userSimulatorService.next(dto);
  }
}
