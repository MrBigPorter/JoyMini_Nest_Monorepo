import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AUDIT_ACTION, AUDIT_MODULE, Role } from '@lucky/shared';
import { Audit } from '@api/common/audit/audit.decorator';
import { CurrentUserId } from '@api/common/decorators/user.decorator';
import { AdminJwtAuthGuard } from '../auth/admin-jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { EvalConfigSeedService } from './eval-config-seed.service';
import { EvalEvaluatorService } from './eval-evaluator.service';
import { EvalRuleService } from './eval-rule.service';
import { EvalScoreService } from './eval-score.service';
import { EvalDatasetVersionService } from './eval-dataset-version.service';
import { EvalVariableMappingService } from './eval-variable-mapping.service';
import {
  ActivateDatasetVersionDto,
  AssignRuleEvaluatorDto,
  CreateEvalEvaluatorDto,
  CreateEvalRuleVersionDto,
  CreateEvaluatorVersionDto,
  CreateVariableMappingDto,
  CreateVariableMappingVersionDto,
  DisableAssignmentQueryDto,
  EvalScoreQueryDto,
  EvaluatorActiveMutationDto,
  MutationReasonQueryDto,
  PublishDatasetVersionDto,
  WriteEvalScoreDto,
} from './dto/eval-config.dto';
import { EvalPageQueryDto } from './dto/eval-run.dto';

/**
 * 评测配置面：判官、规则、分数。
 *
 * 读 VIEWER+，写 ADMIN+；写操作由审计拦截器补基线记录。
 * 这里不 gate `switches.evalEnabled`：配置读写与修复入口在评测关闭时
 * 仍需可用，否则关闭评测后无法修复内置判官。
 */
@ApiTags('Admin AI Eval Config')
@Controller('admin/ai-eval/config')
@UseGuards(AdminJwtAuthGuard, RolesGuard)
export class EvalConfigController {
  constructor(
    private readonly evaluatorService: EvalEvaluatorService,
    private readonly ruleService: EvalRuleService,
    private readonly scoreService: EvalScoreService,
    private readonly datasetVersionService: EvalDatasetVersionService,
    private readonly variableMappingService: EvalVariableMappingService,
    private readonly seedService: EvalConfigSeedService,
  ) {}

  @Get('evaluators')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: '判官列表（含激活版本与未删除版本）' })
  listEvaluators() {
    return this.evaluatorService.list();
  }

  @Get('evaluators/:evaluatorId/versions')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: '判官版本历史（版本倒序）' })
  listVersions(@Param('evaluatorId') evaluatorId: string) {
    return this.evaluatorService.listVersions(evaluatorId);
  }

  @Post('evaluators')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.EVAL_EVALUATOR_VERSION_CREATE,
    risk: 'high',
  })
  @ApiOperation({ summary: '新建自定义判官（v1 并激活）' })
  createEvaluator(
    @Body() dto: CreateEvalEvaluatorDto,
    @CurrentUserId() actorId: string,
  ) {
    return this.evaluatorService.create(dto, actorId);
  }

  @Post('evaluators/:evaluatorId/versions')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.EVAL_EVALUATOR_VERSION_CREATE,
    targetParam: 'evaluatorId',
    risk: 'high',
  })
  @ApiOperation({ summary: '复制出新版本并激活（内置判官拒绝）' })
  createVersion(
    @Param('evaluatorId') evaluatorId: string,
    @Body() dto: CreateEvaluatorVersionDto,
    @CurrentUserId() actorId: string,
  ) {
    return this.evaluatorService.createVersion(evaluatorId, dto, actorId);
  }

  @Post('evaluators/:evaluatorId/versions/:versionId/activate')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.EVAL_EVALUATOR_ACTIVATE,
    targetParam: 'versionId',
    risk: 'high',
  })
  @ApiOperation({ summary: '切换激活版本（回滚只切指针）' })
  activateVersion(
    @Param('evaluatorId') evaluatorId: string,
    @Param('versionId') versionId: string,
    @Body() dto: EvaluatorActiveMutationDto,
  ) {
    return this.evaluatorService.activate(
      evaluatorId,
      versionId,
      dto.expectedVersion,
      dto.reason,
    );
  }

  @Post('evaluators/:evaluatorId/deactivate')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.EVAL_EVALUATOR_DEACTIVATE,
    targetParam: 'evaluatorId',
    risk: 'high',
  })
  @ApiOperation({ summary: '停用判官（清空激活指针，保留历史）' })
  deactivate(
    @Param('evaluatorId') evaluatorId: string,
    @Body() dto: EvaluatorActiveMutationDto,
  ) {
    return this.evaluatorService.deactivate(
      evaluatorId,
      dto.expectedVersion,
      dto.reason,
    );
  }

  @Delete('versions/:versionId')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.EVAL_EVALUATOR_DELETE,
    targetParam: 'versionId',
    risk: 'high',
  })
  @ApiOperation({ summary: '软删未被引用的草案版本' })
  deleteVersion(
    @Param('versionId') versionId: string,
    @Query() query: MutationReasonQueryDto,
  ) {
    return this.evaluatorService.softDeleteVersion(versionId, query.reason);
  }

  @Post('versions/:versionId/restore')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.EVAL_EVALUATOR_RESTORE,
    targetParam: 'versionId',
    risk: 'high',
  })
  @ApiOperation({ summary: '恢复已软删的草案版本' })
  restoreVersion(
    @Param('versionId') versionId: string,
    @Query() query: MutationReasonQueryDto,
  ) {
    return this.evaluatorService.restoreVersion(versionId, query.reason);
  }

  @Get('rules')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: '规则版本与指派列表' })
  listRules() {
    return this.ruleService.list();
  }

  @Get('datasets/:datasetId/versions')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: '数据集版本历史（版本倒序）' })
  listDatasetVersions(@Param('datasetId') datasetId: string) {
    return this.datasetVersionService.listVersions(datasetId);
  }

  @Get('datasets/:datasetId/versions/active')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: '读取当前激活的数据集版本' })
  getActiveDatasetVersion(@Param('datasetId') datasetId: string) {
    return this.datasetVersionService.getActiveVersion(datasetId);
  }

  @Post('datasets/:datasetId/versions/publish')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.EVAL_DATASET_VERSION_PUBLISH,
    targetParam: 'datasetId',
    reasonParam: 'reason',
  })
  @ApiOperation({ summary: '发布不可变数据集版本并激活（同内容幂等）' })
  publishDatasetVersion(
    @Param('datasetId') datasetId: string,
    @Body() dto: PublishDatasetVersionDto,
    @CurrentUserId() actorId: string,
  ) {
    return this.datasetVersionService.publish(datasetId, actorId, dto.reason);
  }

  @Post('datasets/:datasetId/versions/:versionId/activate')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.EVAL_DATASET_VERSION_ACTIVATE,
    targetParam: 'versionId',
    reasonParam: 'reason',
  })
  @ApiOperation({ summary: '激活/回滚数据集版本（只切指针）' })
  activateDatasetVersion(
    @Param('datasetId') datasetId: string,
    @Param('versionId') versionId: string,
    @Body() _dto: ActivateDatasetVersionDto = {},
  ) {
    // 回滚原因由审计拦截器从请求体读取，服务只负责切换激活指针。
    return this.datasetVersionService.activate(datasetId, versionId);
  }

  @Get('datasets/:datasetId/versions/:versionId/changes')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: '相邻版本用例差异明细（首版列出全部）' })
  readVersionChanges(
    @Param('datasetId') datasetId: string,
    @Param('versionId') versionId: string,
  ) {
    return this.datasetVersionService.readVersionChanges(datasetId, versionId);
  }

  @Get('datasets/:datasetId/versions/:versionId/cases')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: '按钉住版本还原用例内容' })
  async readPinnedCases(
    @Param('datasetId') datasetId: string,
    @Param('versionId') versionId: string,
    @Query() query: EvalPageQueryDto = {},
  ) {
    const cases = await this.datasetVersionService.readPinnedCases(
      datasetId,
      versionId,
    );
    if (query.page === undefined && query.pageSize === undefined) return cases;
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 200;
    const start = (page - 1) * pageSize;
    return {
      items: cases.slice(start, start + pageSize),
      total: cases.length,
      page,
      pageSize,
    };
  }

  @Get('variable-mappings')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: '变量映射列表（含激活版本与版本历史）' })
  listVariableMappings() {
    return this.variableMappingService.list();
  }

  @Get('variable-mappings/:mappingId/versions')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: '变量映射版本历史（版本倒序）' })
  listVariableMappingVersions(@Param('mappingId') mappingId: string) {
    return this.variableMappingService.listVersions(mappingId);
  }

  @Post('variable-mappings')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.EVAL_VARIABLE_MAPPING_WRITE,
    targetParam: 'key',
  })
  @ApiOperation({ summary: '新建自定义变量映射（v1 并激活）' })
  createVariableMapping(
    @Body() dto: CreateVariableMappingDto,
    @CurrentUserId() actorId: string,
  ) {
    return this.variableMappingService.create(dto, actorId);
  }

  @Post('variable-mappings/:mappingId/versions')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.EVAL_VARIABLE_MAPPING_WRITE,
    targetParam: 'mappingId',
  })
  @ApiOperation({ summary: '追加映射版本并激活（内置映射拒绝）' })
  createVariableMappingVersion(
    @Param('mappingId') mappingId: string,
    @Body() dto: CreateVariableMappingVersionDto,
    @CurrentUserId() actorId: string,
  ) {
    return this.variableMappingService.createVersion(mappingId, dto, actorId);
  }

  @Post('variable-mappings/:mappingId/versions/:versionId/activate')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.EVAL_VARIABLE_MAPPING_ACTIVATE,
    targetParam: 'versionId',
  })
  @ApiOperation({ summary: '激活/回滚变量映射版本（只切指针）' })
  activateVariableMappingVersion(
    @Param('mappingId') mappingId: string,
    @Param('versionId') versionId: string,
  ) {
    return this.variableMappingService.activate(mappingId, versionId);
  }

  @Post('rules')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.EVAL_RULE_WRITE,
    targetParam: 'ruleKey',
    risk: 'high',
  })
  @ApiOperation({ summary: '按 ruleKey 追加一个规则版本' })
  appendRuleVersion(
    @Body() dto: CreateEvalRuleVersionDto,
    @CurrentUserId() actorId: string,
  ) {
    return this.ruleService.appendVersion(dto, actorId);
  }

  @Post('rules/:ruleId/assignments')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.EVAL_RULE_ASSIGN,
    targetParam: 'ruleId',
    risk: 'high',
  })
  @ApiOperation({ summary: '给规则指派判官版本（重复指派幂等）' })
  assignEvaluator(
    @Param('ruleId') ruleId: string,
    @Body() dto: AssignRuleEvaluatorDto,
    @CurrentUserId() actorId: string,
  ) {
    return this.ruleService.assign(
      ruleId,
      dto.evaluatorVersionId,
      actorId,
      dto.expectedVersion,
      dto.reason,
    );
  }

  @Delete('assignments/:assignmentId')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @HttpCode(HttpStatus.OK)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.EVAL_RULE_ASSIGN,
    targetParam: 'assignmentId',
    risk: 'high',
  })
  @ApiOperation({ summary: '停用规则指派（关闭生效区间）' })
  disableAssignment(
    @Param('assignmentId') assignmentId: string,
    @Query() query: DisableAssignmentQueryDto,
  ) {
    return this.ruleService.disableAssignment(
      assignmentId,
      query.expectedVersion,
      query.reason,
    );
  }

  @Get('scores')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: '按运行读取判官分数' })
  listScores(@Query() query: EvalScoreQueryDto) {
    return this.scoreService.listByRun(query.runId);
  }

  @Post('scores')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.EVAL_SCORE_WRITE,
    targetParam: 'runId',
  })
  @ApiOperation({ summary: '幂等写入判官分数' })
  writeScore(@Body() dto: WriteEvalScoreDto) {
    return this.scoreService.write(dto);
  }

  @Post('seed/repair')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.EVAL,
    action: AUDIT_ACTION.EVAL_CONFIG_SEED_REPAIR,
  })
  @ApiOperation({ summary: '重新预置并激活内置判官与变量映射' })
  async repairSeed() {
    const evaluators = await this.seedService.seedBuiltinEvaluators({
      activate: true,
    });
    const variableMapping = await this.seedService.seedBuiltinVariableMapping({
      activate: true,
    });
    return { evaluators, variableMapping };
  }
}
