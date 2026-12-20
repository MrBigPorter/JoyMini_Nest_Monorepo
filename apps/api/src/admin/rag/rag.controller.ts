import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  ParseFilePipe,
  MaxFileSizeValidator,
  HttpCode,
  HttpStatus,
  BadRequestException,
  ParseIntPipe,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiConsumes,
  ApiBody,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiParam,
} from '@nestjs/swagger';
import { FileInterceptor } from '@nestjs/platform-express';
import { AdminJwtAuthGuard } from '../auth/admin-jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { Role, AUDIT_ACTION, AUDIT_MODULE } from '@lucky/shared';
import { Audit } from '@api/common/audit/audit.decorator';
import {
  CurrentRole,
  CurrentUserId,
} from '@api/common/decorators/user.decorator';

import { RagService } from './rag.service';
import { RagSyncService } from './rag-sync.service';
import { RagIndexReconcileService } from './rag-index-reconcile.service';
import { RagDocumentVersionService } from './rag-document-version.service';
import { CreateRagDocDto } from './dto/create-rag-doc.dto';
import { UpdateRagDocDto } from './dto/update-rag-doc.dto';
import { QueryRagDocDto } from './dto/query-rag-doc.dto';
import { UploadRagDocDto } from './dto/upload-rag-doc.dto';
import { RollbackVersionDto } from './dto/rollback-version.dto';
import {
  ListDocumentVersionsDto,
  RollbackDocumentVersionDto,
} from './dto/document-version.dto';
import { SearchRagDto } from './dto/search-rag.dto';
import { JudgeRagDto } from './dto/judge-rag.dto';
import { RejectRagContentGuard } from './reject-rag-content.guard';
import { KbVersionService } from '@api/client/ai-customer/knowledge/kb-version.service';
import { RagRetrievalService } from '@api/client/ai-customer/knowledge/rag-retrieval.service';
import { CorpusFingerprintService } from '@api/common/knowledge/corpus-fingerprint.service';
import { KnowledgeFactService } from './knowledge-fact.service';
import { RagFaithfulnessService } from './rag-faithfulness.service';
import { ReviewQualityDto } from './dto/review-quality.dto';
import {
  RagDocResponseDto,
  RagDocListResponseDto,
} from './dto/rag-doc-response.dto';

@ApiTags('Admin RAG Knowledge Base')
@Controller('admin/rag/documents')
@UseGuards(AdminJwtAuthGuard, RolesGuard)
export class RagController {
  constructor(
    private readonly ragService: RagService,
    private readonly ragSyncService: RagSyncService,
    private readonly ragIndexReconcileService: RagIndexReconcileService,
    private readonly kbVersionService: KbVersionService,
    private readonly ragRetrievalService: RagRetrievalService,
    private readonly ragFaithfulnessService: RagFaithfulnessService,
    private readonly corpusFingerprintService: CorpusFingerprintService,
    private readonly documentVersionService: RagDocumentVersionService,
    private readonly knowledgeFactService: KnowledgeFactService,
  ) {}

  // ==================== Retrieval Eval ====================

  /**
   * LLM-as-Judge：判断回答质量（v6 默认按预期答案 + 角色证据做正确性判定；
   * 无 expectedAnswer 且无来源时返回 not_applicable/missing_reference）。
   */
  @Post('judge')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Judge RAG faithfulness (LLM-as-Judge)' })
  async judge(@Body() dto: JudgeRagDto) {
    return this.ragFaithfulnessService.judge({
      question: dto.question,
      answer: dto.answer,
      sources: dto.sources,
      expectedDocIds: dto.expectedDocIds,
      citedDocIds: dto.citedDocIds,
      citedChunkIds: dto.citedChunkIds,
      expectedAnswer: dto.expectedAnswer,
      requiredFacts: dto.requiredFacts,
      repeats: dto.repeats,
      judgeSpecVersion: dto.judgeSpecVersion,
    });
  }

  /**
   * 管理端知识库检索（离线评测/调试用）。
   * 与线上 AI 对话共用 RagRetrievalService，确保评测的是同一条检索链路。
   */
  @Post('search')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Retrieve knowledge chunks (eval/debug)' })
  async search(@Body() dto: SearchRagDto) {
    const options = {
      domain: dto.domain,
      topK: dto.topK ?? 5,
      minScore: dto.minScore,
      useRerank: dto.rerank,
    };

    const toResponse = (r: any) => ({
      chunkId: r.chunkId,
      documentId: r.documentId,
      docId: r.docId,
      title: r.title,
      domain: r.domain,
      score: r.score,
      contentPreview: r.content.slice(0, 300),
    });

    // debug=true 才多返回分层明细；默认响应结构保持不变
    if (dto.debug) {
      const { results, debug } =
        await this.ragRetrievalService.retrieveDetailed(dto.query, options);
      return { results: results.map(toResponse), debug };
    }

    const results = await this.ragRetrievalService.retrieve(dto.query, options);
    return results.map(toResponse);
  }

  // ==================== CRUD ====================

  @Post()
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.KNOWLEDGE,
    action: AUDIT_ACTION.KNOWLEDGE_CREATE,
  })
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a knowledge document' })
  @ApiCreatedResponse({ type: RagDocResponseDto })
  async create(
    @Body() dto: CreateRagDocDto,
    @CurrentUserId() actorId: string,
  ): Promise<RagDocResponseDto> {
    return this.ragService.create(dto, actorId);
  }

  @Get()
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({
    summary:
      'List documents (paginated, filterable by domain/search/priority/isActive)',
  })
  @ApiOkResponse({ type: RagDocListResponseDto })
  async list(@Query() query: QueryRagDocDto): Promise<RagDocListResponseDto> {
    return this.ragService.list(query);
  }

  // 静态路由必须放在 `:id` 之前，否则 `/quality-stats` 会被当成文档 ID。
  @Get('quality-stats')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: 'Get quality statistics overview' })
  async getQualityStats() {
    return this.ragService.getQualityStats();
  }

  @Post(':id/quality/recompute')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.KNOWLEDGE,
    action: AUDIT_ACTION.KNOWLEDGE_QUALITY_RECOMPUTE,
    targetParam: 'id',
  })
  @ApiOperation({
    summary: 'Recompute parse quality checks for current document',
  })
  async recomputeQuality(
    @Param('id') id: string,
    @CurrentUserId() actorId?: string,
  ) {
    return this.ragService.recomputeQuality(id, actorId);
  }

  @Post(':id/quality/review')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.KNOWLEDGE,
    action: AUDIT_ACTION.KNOWLEDGE_QUALITY_REVIEW,
    targetParam: 'id',
  })
  @ApiOperation({
    summary: 'Mark current document version as quality-reviewed',
  })
  async reviewQuality(
    @Param('id') id: string,
    @Body() dto: ReviewQualityDto,
    @CurrentUserId() actorId?: string,
  ) {
    return this.ragService.reviewQuality(id, actorId, dto?.note);
  }

  @Get('meta/domains')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: 'Get distinct domain list for filter dropdown' })
  async getDomains(@Query('status') status?: string): Promise<string[]> {
    // 域列表跟随列表状态：回收站视图也要能按域过滤。
    const safeStatus =
      status === 'deleted' || status === 'all' ? status : 'active';
    return this.ragService.getDomains(safeStatus);
  }

  /**
   * 当前语料指纹（只读派生视图）。
   * 只覆盖正在服务的 activeVersion 内容，不返回正文，不查 Meilisearch。
   */
  @Get('meta/corpus-fingerprint')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({
    summary: 'Get current corpus fingerprint (active content only)',
  })
  async getCorpusFingerprint() {
    return this.corpusFingerprintService.getCurrent();
  }

  @Get(':id')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: 'Get document detail by ID' })
  @ApiOkResponse({ type: RagDocResponseDto })
  @ApiParam({ name: 'id', description: 'Document UUID' })
  async getById(
    @Param('id') id: string,
    @Query('includeDeleted') includeDeleted?: string,
    @CurrentRole() role?: string | null,
  ): Promise<RagDocResponseDto> {
    // 只有管理员能显式读取回收站里的文档；VIEWER 一律按「不存在」处理。
    const canSeeDeleted = role === Role.SUPER_ADMIN || role === Role.ADMIN;
    return this.ragService.getById(id, {
      includeDeleted: canSeeDeleted && includeDeleted === 'true',
    });
  }

  @Patch(':id')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @UseGuards(RejectRagContentGuard)
  @Audit({
    module: AUDIT_MODULE.KNOWLEDGE,
    action: AUDIT_ACTION.KNOWLEDGE_UPDATE,
    targetParam: 'id',
  })
  @ApiOperation({
    summary:
      'Update document metadata (content must use upload or :id/content)',
  })
  @ApiOkResponse({ type: RagDocResponseDto })
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateRagDocDto,
  ): Promise<RagDocResponseDto> {
    return this.ragService.update(id, dto);
  }

  @Delete(':id')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.KNOWLEDGE,
    action: AUDIT_ACTION.KNOWLEDGE_DELETE,
    targetParam: 'id',
  })
  @ApiOperation({
    summary: 'Soft delete document (moves to recycle bin, keeps children)',
  })
  @ApiParam({ name: 'id', description: 'Document UUID' })
  async delete(@Param('id') id: string): Promise<RagDocResponseDto> {
    return this.ragService.delete(id);
  }

  @Patch(':id/restore')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.KNOWLEDGE,
    action: AUDIT_ACTION.KNOWLEDGE_RESTORE,
    targetParam: 'id',
  })
  @ApiOperation({
    summary: 'Restore a soft-deleted document and re-queue indexing',
  })
  @ApiParam({ name: 'id', description: 'Document UUID' })
  async restore(
    @Param('id') id: string,
  ): Promise<RagDocResponseDto & { reindexQueued: boolean }> {
    const { document, reindexQueued } = await this.ragService.restore(id);
    return { ...document, reindexQueued };
  }

  // ==================== Upload (drag-drop .md / .pdf) ====================
  //
  // 为什么这个上传流程不需要 OCR？
  //
  //   1. 系统只接受 .md 和 .pdf 两种格式（见 FileInterceptor 配置和 ApiBody schema）
  //   2. .md 文件是纯文本，file.buffer 直接 toString('utf-8') 即可得到内容
  //   3. .pdf 文件使用 pdf-parse 提取文本流（只读 PDF 中的文字编码，不做 OCR）
  //   4. 图片格式（.png, .jpg, .jpeg）被拒绝——因为 RAG 知识库只存文本，不存图片
  //
  //   如果未来需要支持扫描件/图片，需要：
  //     a. 修改 FileInterceptor 的 limits（可能需要更大的 size limit）
  //     b. 新增一个支持 OCR 的 TextExtractor（如集成 Tesseract.js）
  //     c. 在 RagSyncService 中注册新 extractor
  //
  // FileInterceptor（NestJS 对 multer 的封装）做的事情：
  //   1. 检查请求 Content-Type → 必须是 multipart/form-data
  //   2. 解析 multipart body → 按 boundary 分割不同的 form field
  //   3. 找到 name=file 的字段 → 读取文件内容到内存（buffer）
  //   4. 如果文件 > 10MB → 抛 PayloadTooLargeError
  //   5. 在 request 上挂载 file 对象 → 通过 @UploadedFile() 注入到参数
  //
  // Express.Multer.File 的结构：
  //   {
  //     fieldname: 'file',          // 表单字段名
  //     originalname: 'refund-policy.en.md',  // 原始文件名
  //     encoding: '7bit',           // 编码方式
  //     mimetype: 'text/markdown',  // MIME 类型（浏览器决定，不可靠）
  //     buffer: <Buffer ...>,       // 整个文件内容在内存中
  //     size: 1234,                 // 文件大小（字节）
  //   }
  //
  // ParseFilePipe 是第二道验证：
  //   第一道：FileInterceptor 的 limits.fileSize（multer 级别）
  //   第二道：MaxFileSizeValidator（NestJS Pipe 级别）
  //   双重验证是 NestJS 推荐做法，确保即使 multer 配置被误改也有兜底。
  // ====================

  @Post('upload')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.KNOWLEDGE,
    action: AUDIT_ACTION.KNOWLEDGE_UPLOAD,
  })
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 10 * 1024 * 1024 }, // 10MB max
    }),
  )
  @ApiOperation({
    summary: 'Upload .md or .pdf document (drag-drop), max 10MB',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    required: true,
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: {
          type: 'string',
          format: 'binary',
          description: '.md or .pdf file (max 10MB)',
        },
        domain: {
          type: 'string',
          description: 'Override domain, e.g. order, product',
        },
        locale: { type: 'string', description: 'Override locale, e.g. en, zh' },
        keywords: {
          type: 'string',
          description: 'Comma-separated keywords, e.g. refund,return',
        },
        contentType: { type: 'string', description: 'Content type override' },
        priority: {
          type: 'string',
          enum: ['P0', 'P1', 'P2'],
          description: 'Priority override',
        },
      },
    },
  })
  async upload(
    @UploadedFile(
      new ParseFilePipe({
        validators: [new MaxFileSizeValidator({ maxSize: 10 * 1024 * 1024 })],
        fileIsRequired: true,
      }),
    )
    file: Express.Multer.File,
    @Body() dto: UploadRagDocDto,
    @CurrentUserId() actorId: string,
  ): Promise<{ document: RagDocResponseDto; action: 'created' | 'updated' }> {
    // 调用 ragSyncService.uploadFile() 完成 7 步流程：
    //   1. Strategy 模式选择文件提取器
    //   2. 提取纯文本内容 + 元数据（纯文本操作，无 OCR）
    //   3. 合并元数据（frontmatter > overrides > 默认值）
    //   4. upsert 到 knowledge_documents 表
    //   5. 切片（RecursiveCharacterTextSplitter）
    //   6. 向量化（bge-m3 → 1024 维向量 → pgvector）
    //   7. 返回结果给前端
    return this.ragSyncService.uploadFile(file, dto, actorId);
  }

  // ==================== Chunk operations (Phase 4a) ====================

  @Get(':id/chunks')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({
    summary: 'Get chunks for a document (defaults to the active version)',
  })
  @ApiParam({ name: 'id', description: 'Document UUID' })
  @ApiParam({
    name: 'version',
    required: false,
    description: 'Optional document version; defaults to activeVersion',
  })
  async getChunks(
    @Param('id') id: string,
    @Query('version', new ParseIntPipe({ optional: true })) version?: number,
  ) {
    return this.ragService.getChunks(id, version);
  }

  @Get(':id/sections')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: 'Get the section manifest of the active version' })
  @ApiParam({ name: 'id', description: 'Document UUID' })
  async getSections(@Param('id') id: string) {
    return this.ragService.getSections(id);
  }

  @Get(':id/chunks/diff')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: 'Diff the two latest chunk versions' })
  @ApiParam({ name: 'id', description: 'Document UUID' })
  async getChunksDiff(@Param('id') id: string) {
    return this.ragService.getChunksDiff(id);
  }

  @Post(':id/reindex')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.KNOWLEDGE,
    action: AUDIT_ACTION.KNOWLEDGE_REINDEX,
    targetParam: 'id',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Re-chunk and re-embed a document (delete old + recreate)',
  })
  @ApiParam({ name: 'id', description: 'Document UUID' })
  async reindex(@Param('id') id: string) {
    return this.ragService.reindex(id);
  }

  /**
   * 以 PG active 版本为准对账两个 Meili 索引：
   * 删除孤儿、补缺失；不改变 activeVersion，幂等。
   */
  @Post(':id/reconcile-index')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.KNOWLEDGE,
    action: AUDIT_ACTION.KNOWLEDGE_REINDEX,
    targetParam: 'id',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Reconcile Meilisearch chunk & section indexes with the PG active version',
  })
  @ApiParam({ name: 'id', description: 'Document UUID' })
  async reconcileIndex(@Param('id') id: string) {
    return this.ragIndexReconcileService.reconcileDocument(id);
  }

  // ==================== 正文版本快照 ====================

  @Get(':id/versions')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({
    summary: 'List snapshot versions of a document (newest first)',
  })
  @ApiParam({ name: 'id', description: 'Document ID' })
  async listVersions(
    @Param('id') id: string,
    @Query() query: ListDocumentVersionsDto,
  ) {
    return this.documentVersionService.listVersions(id, query);
  }

  @Get(':id/versions/:version')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: 'Get a snapshot version with full content' })
  @ApiParam({ name: 'id', description: 'Document ID' })
  @ApiParam({ name: 'version', description: 'Snapshot version' })
  async getVersion(
    @Param('id') id: string,
    @Param('version', ParseIntPipe) version: number,
  ) {
    return this.documentVersionService.getVersion(id, version);
  }

  @Get(':id/versions/:version/facts')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({
    summary: 'Get structured fact set status and facts of a document version',
  })
  @ApiParam({ name: 'id', description: 'Document ID' })
  @ApiParam({ name: 'version', description: 'Snapshot version' })
  async getVersionFacts(
    @Param('id') id: string,
    @Param('version', ParseIntPipe) version: number,
  ) {
    return this.knowledgeFactService.getVersionFacts(id, version);
  }

  /**
   * 事实抽取回填：对指定文档版本触发一次结构化事实集抽取。
   * 幂等：已有 ready 事实集直接复用；`force=true` 时强制重抽；
   * 失败会落 failed 与原因供查询。
   */
  @Post(':id/versions/:version/facts/extract')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.KNOWLEDGE,
    action: AUDIT_ACTION.KNOWLEDGE_PROCESS,
    targetParam: 'id',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Extract/backfill structured fact set for a document version',
  })
  @ApiParam({ name: 'id', description: 'Document ID' })
  @ApiParam({ name: 'version', description: 'Snapshot version' })
  async extractVersionFacts(
    @Param('id') id: string,
    @Param('version', ParseIntPipe) version: number,
    @Query('force') force?: string,
  ) {
    // 先确认文档存在且未删除，避免为无效 id 创建孤儿事实集。
    await this.ragService.getById(id);
    return this.knowledgeFactService.extractForVersion(id, version, {
      force: force === 'true' || force === '1',
    });
  }

  @Get(':id/versions/:version/diff')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({
    summary: 'Diff a snapshot version against the current content',
  })
  async diffVersion(
    @Param('id') id: string,
    @Param('version', ParseIntPipe) version: number,
  ) {
    return this.documentVersionService.diffVersion(id, version);
  }

  /**
   * 快照恢复式回滚：以目标版本正文创建一个新版本，再重切/重向量化。
   * 旧的 `POST /:id/rollback` 只切索引，不恢复正文，保留给兼容调用。
   */
  @Post(':id/versions/:version/rollback')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.KNOWLEDGE,
    action: AUDIT_ACTION.KNOWLEDGE_ROLLBACK,
    targetParam: 'id',
    risk: 'high',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Restore a snapshot version as a new version' })
  async rollbackToVersion(
    @Param('id') id: string,
    @Param('version', ParseIntPipe) version: number,
    @Body() dto: RollbackDocumentVersionDto,
    @CurrentUserId() actorId: string,
  ) {
    return this.documentVersionService.rollback(id, version, dto, actorId);
  }

  @Post(':id/rollback')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.KNOWLEDGE,
    action: AUDIT_ACTION.KNOWLEDGE_ROLLBACK,
    targetParam: 'id',
    risk: 'high',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Roll back to a previous version (flags only, no re-index)',
  })
  @ApiParam({ name: 'id', description: 'Document ID' })
  async rollbackVersion(
    @Param('id') id: string,
    @Body() dto: RollbackVersionDto,
  ) {
    return this.kbVersionService.rollback(id, dto.toVersion);
  }

  // ==================== 分步处理 ====================

  @Post(':id/process/chunk')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.KNOWLEDGE,
    action: AUDIT_ACTION.KNOWLEDGE_PROCESS,
    targetParam: 'id',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Chunk a document (parsed → chunked)' })
  async processChunk(@Param('id') id: string) {
    return this.ragService.processStepChunk(id);
  }

  @Post(':id/process/embed')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.KNOWLEDGE,
    action: AUDIT_ACTION.KNOWLEDGE_PROCESS,
    targetParam: 'id',
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Embed a document (chunked → embedded), submit to BullMQ',
  })
  async processEmbed(@Param('id') id: string) {
    return this.ragService.processStepEmbed(id);
  }

  @Get(':id/process/status')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({ summary: 'Get document processing status' })
  async getProcessStatus(@Param('id') id: string) {
    return this.ragService.getProcessStatus(id);
  }

  // ==================== Bulk operations ====================

  @Post('reindex-all')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.KNOWLEDGE,
    action: AUDIT_ACTION.KNOWLEDGE_REINDEX,
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Reindex all active documents (bulk re-chunk + re-embed + sync to Meilisearch)',
  })
  async reindexAll() {
    return this.ragService.reindexAll();
  }

  // ==================== Quality stats moved above :id ====================

  // ═══════════════════════════════════════════════════════════════════════════
  // 双源对撞 — Diff + Content Edit
  // ═══════════════════════════════════════════════════════════════════════════

  @Get(':id/diff')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.VIEWER)
  @ApiOperation({
    summary: 'Get dual-source diff (pdf-parse vs Unstructured) for a document',
  })
  @ApiParam({ name: 'id', description: 'Document UUID' })
  async getDiff(@Param('id') id: string) {
    return this.ragService.getDiff(id);
  }

  @Patch(':id/content')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  @Audit({
    module: AUDIT_MODULE.KNOWLEDGE,
    action: AUDIT_ACTION.KNOWLEDGE_UPDATE_CONTENT,
    targetParam: 'id',
  })
  @ApiOperation({
    summary:
      'Update document content (after manual review), triggers re-chunk + re-embed',
  })
  @ApiParam({ name: 'id', description: 'Document UUID' })
  async updateContent(
    @Param('id') id: string,
    @Body('content') content: string,
    @CurrentUserId() actorId: string,
  ) {
    if (!content) {
      throw new BadRequestException('content is required');
    }
    return this.ragService.updateContent(id, content, actorId);
  }
}
