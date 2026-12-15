import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { AdminJwtAuthGuard } from '../auth/admin-jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { Audit } from '@api/common/audit/audit.decorator';
import { AUDIT_ACTION, AUDIT_MODULE, Role } from '@lucky/shared';
import { AiPromptService } from './ai-prompt.service';
import { CurrentUserId } from '@api/common/decorators/user.decorator';
import { CreatePromptDto } from './dto/create-prompt.dto';
import { UpdatePromptDto } from './dto/update-prompt.dto';
import { QueryPromptDto } from './dto/query-prompt.dto';
import { CreatePromptVersionDto } from './dto/create-prompt-version.dto';

@ApiTags('Admin AI Prompt')
@ApiBearerAuth()
@UseGuards(AdminJwtAuthGuard, RolesGuard)
@Controller('admin/ai-prompt')
export class AiPromptController {
  constructor(private readonly service: AiPromptService) {}

  // ---- Template & Tool APIs (must be before :id routes) ----

  @Get('templates')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.EDITOR, Role.VIEWER)
  @ApiOperation({ summary: 'List all available prompt templates' })
  async getTemplates() {
    return this.service.getTemplates();
  }

  @Get('templates/:domain')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.EDITOR, Role.VIEWER)
  @ApiOperation({ summary: 'Get prompt template by domain' })
  async getTemplate(@Param('domain') domain: string) {
    return this.service.getTemplate(domain);
  }

  @Get('tools')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.EDITOR, Role.VIEWER)
  @ApiOperation({ summary: 'Get tools for a domain (or all tools)' })
  async getTools(@Query('domain') domain?: string) {
    return this.service.getTools(domain);
  }

  @Post('sync')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.PROMPT,
    action: AUDIT_ACTION.PROMPT_SYNC,
  })
  @ApiOperation({
    summary: 'Sync code prompts into the database (admin overrides are kept)',
  })
  async sync() {
    return this.service.syncFromCode();
  }

  @Post('preview')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.EDITOR, Role.VIEWER)
  @ApiOperation({
    summary:
      'Validate a prompt config and preview the assembled system prompt using live tools',
  })
  async previewConfig(
    @Body() body: { config: Record<string, unknown>; domain?: string },
  ) {
    return this.service.previewConfig(body?.config ?? {}, body?.domain);
  }

  @Post()
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.EDITOR)
  @Audit({
    module: AUDIT_MODULE.PROMPT,
    action: AUDIT_ACTION.PROMPT_CREATE,
    targetParam: 'name',
  })
  @ApiOperation({ summary: 'Create a new prompt' })
  async create(@Body() dto: CreatePromptDto) {
    return this.service.create(dto);
  }

  @Get()
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.EDITOR, Role.VIEWER)
  @ApiOperation({ summary: 'List prompts' })
  async list(@Query() query: QueryPromptDto) {
    return this.service.list(query);
  }

  @Get(':id/preview')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.EDITOR, Role.VIEWER)
  @ApiOperation({
    summary: 'Preview the assembled system prompt for an active or specified version',
  })
  async previewVersion(
    @Param('id') id: string,
    @Query('version') version?: string,
  ) {
    return this.service.previewVersion(
      id,
      version !== undefined ? parseInt(version, 10) : undefined,
    );
  }

  @Get(':id')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.EDITOR, Role.VIEWER)
  @ApiOperation({ summary: 'Get prompt detail with version history' })
  async getById(@Param('id') id: string) {
    return this.service.getById(id);
  }

  @Put(':id')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.EDITOR)
  @Audit({
    module: AUDIT_MODULE.PROMPT,
    action: AUDIT_ACTION.PROMPT_UPDATE,
    targetParam: 'id',
  })
  @ApiOperation({ summary: 'Update prompt metadata' })
  async update(@Param('id') id: string, @Body() dto: UpdatePromptDto) {
    return this.service.update(id, dto);
  }

  @Delete(':id')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.PROMPT,
    action: AUDIT_ACTION.PROMPT_DELETE,
    targetParam: 'id',
  })
  @ApiOperation({ summary: 'Archive a prompt (soft delete)' })
  async delete(@Param('id') id: string) {
    return this.service.delete(id);
  }

  // ---- Versions ----

  @Get(':id/versions')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.EDITOR, Role.VIEWER)
  @ApiOperation({ summary: 'List versions for a prompt' })
  async getVersions(@Param('id') id: string) {
    return this.service.getVersions(id);
  }

  @Post(':id/versions')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.EDITOR)
  @Audit({
    module: AUDIT_MODULE.PROMPT,
    action: AUDIT_ACTION.PROMPT_UPDATE,
    targetParam: 'id',
  })
  @ApiOperation({ summary: 'Create a new prompt version' })
  async createVersion(
    @Param('id') id: string,
    @Body() dto: CreatePromptVersionDto,
  ) {
    return this.service.createVersion(id, dto);
  }

  @Put(':id/activate/:version')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.PROMPT,
    action: AUDIT_ACTION.PROMPT_ACTIVATE,
    targetParam: 'id',
    risk: 'high',
  })
  @ApiOperation({ summary: 'Activate a specific version' })
  async activateVersion(
    @Param('id') id: string,
    @Param('version') version: string,
    @CurrentUserId() adminId: string,
  ) {
    return this.service.activateVersion(id, parseInt(version, 10), adminId);
  }

  @Post(':id/rollback')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.PROMPT,
    action: AUDIT_ACTION.PROMPT_ROLLBACK,
    targetParam: 'id',
    risk: 'high',
  })
  @ApiOperation({ summary: 'Roll back to the previous active version' })
  async rollbackVersion(
    @Param('id') id: string,
    @CurrentUserId() adminId: string,
  ) {
    return this.service.rollbackVersion(id, adminId);
  }

  @Get(':id/versions/:v1/diff/:v2')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.EDITOR, Role.VIEWER)
  @ApiOperation({ summary: 'Diff two versions' })
  async diffVersions(
    @Param('id') id: string,
    @Param('v1') v1: string,
    @Param('v2') v2: string,
  ) {
    return this.service.diffVersions(id, parseInt(v1, 10), parseInt(v2, 10));
  }

  // ---- Test ----

  @Post(':id/test')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.EDITOR)
  @ApiOperation({ summary: 'Run a manual test against the prompt' })
  async runTest(@Param('id') id: string, @Body('testQuery') testQuery: string) {
    return this.service.runTest(id, testQuery);
  }

  // ---- Metrics ----

  @Get(':id/metrics')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.EDITOR, Role.VIEWER)
  @ApiOperation({ summary: 'Get per-version metrics comparison' })
  async getMetrics(@Param('id') id: string) {
    return this.service.getMetrics(id);
  }
}
