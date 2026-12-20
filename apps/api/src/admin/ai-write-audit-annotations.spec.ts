// controller 依赖链会加载 meilisearch / p-limit 等 ESM 包，先占位替掉。
jest.mock('meilisearch', () => ({ Meilisearch: class {} }));
jest.mock('p-limit', () => ({
  __esModule: true,
  default:
    () =>
    <T>(fn: () => Promise<T>) =>
      fn(),
}));
// 只校验标注与拦截器：controller 依赖的服务全部换成空类，避免拉起队列/上传链。
jest.mock('./rag/rag.service', () => ({ RagService: class {} }));
jest.mock('./rag/rag-sync.service', () => ({ RagSyncService: class {} }));
jest.mock('./rag/rag-faithfulness.service', () => ({
  RagFaithfulnessService: class {},
}));
jest.mock('./kb-generation/kb-candidates.service', () => ({
  KbCandidatesService: class {},
}));
jest.mock('./kb-generation/kb-keyword-auto-apply.service', () => ({
  KbKeywordAutoApplyService: class {},
}));
jest.mock('@api/client/ai-customer/knowledge/kb-version.service', () => ({
  KbVersionService: class {},
}));
jest.mock('@api/client/ai-customer/knowledge/rag-retrieval.service', () => ({
  RagRetrievalService: class {},
}));
jest.mock('./intent-examples/intent-examples.service', () => ({
  IntentExamplesService: class {},
}));
jest.mock('./ai-prompt/ai-prompt.service', () => ({
  AiPromptService: class {},
}));
jest.mock('./chat/admin-chat.service', () => ({ AdminChatService: class {} }));
jest.mock('./chat/support-sla.service', () => ({
  SupportSlaService: class {},
}));
jest.mock('./support-channel/support-channel.service', () => ({
  SupportChannelService: class {},
}));
jest.mock('@api/common/ai/ai-feedback.service', () => ({
  AiFeedbackService: class {},
}));
jest.mock('./ai-security/ai-security.service', () => ({
  AiSecurityService: class {},
}));
jest.mock('./ai-eval/ai-eval-dataset.service', () => ({
  AiEvalDatasetService: class {},
}));
jest.mock('./ai-eval/ai-eval-judge.service', () => ({
  AiEvalJudgeService: class {},
}));
jest.mock('./ai-eval/ai-eval-judge-attempt.service', () => ({
  AiEvalJudgeAttemptService: class {},
}));
jest.mock('./ai-eval/kb-regression-trigger.service', () => ({
  KbRegressionTriggerService: class {},
}));
jest.mock('./ai-eval/annotation-queue.service', () => ({
  AnnotationQueueService: class {},
}));
jest.mock(
  '@api/client/ai-customer/flow-versioning/flow-state-versioning.service',
  () => ({
    FlowStateVersioningService: class {},
  }),
);
jest.mock('@api/common/queue/queue-monitor.service', () => ({
  QueueMonitorService: class {},
}));
jest.mock('@api/common/queue/ai-task-outbox.service', () => ({
  AiTaskOutboxService: class {},
}));
jest.mock('./ai-memory/ai-memory-admin.service', () => ({
  AiMemoryAdminService: class {},
}));
jest.mock('./ai-analysis/ai-analysis.service', () => ({
  AiAnalysisService: class {},
}));

import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { lastValueFrom, of, throwError } from 'rxjs';
import { AUDIT_METADATA_KEY } from '@api/common/audit/audit.decorator';
import { AuditContextInterceptor } from '@api/common/audit/audit-context.interceptor';
import { markAuditHandled } from '@api/common/logger/trace-context';
import { AiAnalysisController } from './ai-analysis/ai-analysis.controller';
import { RagController } from './rag/rag.controller';
import { KbCandidatesController } from '@api/admin/kb-generation/kb-candidates.controller';
import { IntentExamplesController } from '@api/admin/intent-examples/intent-examples.controller';
import { AiPromptController } from '@api/admin/ai-prompt/ai-prompt.controller';
import { AdminChatController } from '@api/admin/chat/admin-chat.controller';
import { SupportChannelController } from '@api/admin/support-channel/support-channel.controller';
import { AiFeedbackController } from '@api/admin/ai-feedback/ai-feedback.controller';
import { AiSecurityController } from '@api/admin/ai-security/ai-security.controller';
import { AiEvalController } from '@api/admin/ai-eval/ai-eval.controller';
import { AnnotationQueueController } from '@api/admin/ai-eval/annotation-queue.controller';
import { FlowVersioningController } from '@api/admin/flow-versioning/flow-versioning.controller';
import { QueueMonitorController } from '@api/admin/queue/queue-monitor.controller';
import { AiMemoryAdminController } from '@api/admin/ai-memory/ai-memory-admin.controller';

interface WriteCase {
  controller: { prototype: any };
  label: string;
  method: string;
  action: string;
  module: string;
}

const WRITE_CASES: WriteCase[] = [
  {
    controller: RagController,
    label: 'RagController',
    method: 'create',
    action: 'create',
    module: 'knowledge-base',
  },
  {
    controller: RagController,
    label: 'RagController',
    method: 'update',
    action: 'update',
    module: 'knowledge-base',
  },
  {
    controller: RagController,
    label: 'RagController',
    method: 'delete',
    action: 'delete',
    module: 'knowledge-base',
  },
  {
    controller: RagController,
    label: 'RagController',
    method: 'restore',
    action: 'restore',
    module: 'knowledge-base',
  },
  {
    controller: RagController,
    label: 'RagController',
    method: 'upload',
    action: 'upload',
    module: 'knowledge-base',
  },
  {
    controller: RagController,
    label: 'RagController',
    method: 'reindex',
    action: 'reindex',
    module: 'knowledge-base',
  },
  {
    controller: RagController,
    label: 'RagController',
    method: 'rollbackVersion',
    action: 'rollback',
    module: 'knowledge-base',
  },
  {
    controller: RagController,
    label: 'RagController',
    method: 'processChunk',
    action: 'process',
    module: 'knowledge-base',
  },
  {
    controller: RagController,
    label: 'RagController',
    method: 'processEmbed',
    action: 'process',
    module: 'knowledge-base',
  },
  {
    controller: RagController,
    label: 'RagController',
    method: 'reindexAll',
    action: 'reindex',
    module: 'knowledge-base',
  },
  {
    controller: RagController,
    label: 'RagController',
    method: 'updateContent',
    action: 'update-content',
    module: 'knowledge-base',
  },
  {
    controller: KbCandidatesController,
    label: 'KbCandidatesController',
    method: 'batch',
    action: 'batch-review',
    module: 'ai-kb-candidates',
  },
  {
    controller: KbCandidatesController,
    label: 'KbCandidatesController',
    method: 'regenerate',
    action: 'generate',
    module: 'ai-kb-candidates',
  },
  {
    controller: KbCandidatesController,
    label: 'KbCandidatesController',
    method: 'approve',
    action: 'review',
    module: 'ai-kb-candidates',
  },
  {
    controller: KbCandidatesController,
    label: 'KbCandidatesController',
    method: 'reject',
    action: 'review',
    module: 'ai-kb-candidates',
  },
  {
    controller: KbCandidatesController,
    label: 'KbCandidatesController',
    method: 'retarget',
    action: 'review',
    module: 'ai-kb-candidates',
  },
  {
    controller: KbCandidatesController,
    label: 'KbCandidatesController',
    method: 'rollbackKeyword',
    action: 'rollback-keyword',
    module: 'ai-kb-candidates',
  },
  {
    controller: IntentExamplesController,
    label: 'IntentExamplesController',
    method: 'createDomain',
    action: 'create',
    module: 'ai-intent-examples',
  },
  {
    controller: IntentExamplesController,
    label: 'IntentExamplesController',
    method: 'updateDomain',
    action: 'replace',
    module: 'ai-intent-examples',
  },
  {
    controller: IntentExamplesController,
    label: 'IntentExamplesController',
    method: 'reindexDomain',
    action: 'reindex',
    module: 'ai-intent-examples',
  },
  {
    controller: AiPromptController,
    label: 'AiPromptController',
    method: 'sync',
    action: 'sync',
    module: 'ai-prompt',
  },
  {
    controller: AiPromptController,
    label: 'AiPromptController',
    method: 'create',
    action: 'create',
    module: 'ai-prompt',
  },
  {
    controller: AiPromptController,
    label: 'AiPromptController',
    method: 'update',
    action: 'update',
    module: 'ai-prompt',
  },
  {
    controller: AiPromptController,
    label: 'AiPromptController',
    method: 'delete',
    action: 'delete',
    module: 'ai-prompt',
  },
  {
    controller: AiPromptController,
    label: 'AiPromptController',
    method: 'createVersion',
    action: 'update',
    module: 'ai-prompt',
  },
  {
    controller: AiPromptController,
    label: 'AiPromptController',
    method: 'activateVersion',
    action: 'activate',
    module: 'ai-prompt',
  },
  {
    controller: AiPromptController,
    label: 'AiPromptController',
    method: 'rollbackVersion',
    action: 'rollback',
    module: 'ai-prompt',
  },
  {
    controller: AdminChatController,
    label: 'AdminChatController',
    method: 'claimConversation',
    action: 'claim',
    module: 'ai-support-chat',
  },
  {
    controller: AdminChatController,
    label: 'AdminChatController',
    method: 'reply',
    action: 'reply',
    module: 'ai-support-chat',
  },
  {
    controller: AdminChatController,
    label: 'AdminChatController',
    method: 'forceRecall',
    action: 'recall',
    module: 'ai-support-chat',
  },
  {
    controller: AdminChatController,
    label: 'AdminChatController',
    method: 'closeConversation',
    action: 'close',
    module: 'ai-support-chat',
  },
  {
    controller: AdminChatController,
    label: 'AdminChatController',
    method: 'switchHandler',
    action: 'transfer',
    module: 'ai-support-chat',
  },
  {
    controller: SupportChannelController,
    label: 'SupportChannelController',
    method: 'create',
    action: 'create',
    module: 'ai-support-channel',
  },
  {
    controller: SupportChannelController,
    label: 'SupportChannelController',
    method: 'update',
    action: 'update',
    module: 'ai-support-channel',
  },
  {
    controller: SupportChannelController,
    label: 'SupportChannelController',
    method: 'toggle',
    action: 'toggle',
    module: 'ai-support-channel',
  },
  {
    controller: AiFeedbackController,
    label: 'AiFeedbackController',
    method: 'create',
    action: 'create',
    module: 'ai-feedback',
  },
  {
    controller: AiFeedbackController,
    label: 'AiFeedbackController',
    method: 'createRegressionCase',
    action: 'create-regression-case',
    module: 'ai-feedback',
  },
  {
    controller: AiFeedbackController,
    label: 'AiFeedbackController',
    method: 'batchExclude',
    action: 'batch-exclude',
    module: 'ai-feedback',
  },
  {
    controller: AiFeedbackController,
    label: 'AiFeedbackController',
    method: 'update',
    action: 'triage',
    module: 'ai-feedback',
  },
  {
    controller: AiSecurityController,
    label: 'AiSecurityController',
    method: 'triage',
    action: 'triage',
    module: 'ai-security',
  },
  {
    controller: AiEvalController,
    label: 'AiEvalController',
    method: 'createDataset',
    action: 'dataset-create',
    module: 'ai-eval',
  },
  {
    controller: AiEvalController,
    label: 'AiEvalController',
    method: 'addCases',
    action: 'dataset-update',
    module: 'ai-eval',
  },
  {
    controller: AiEvalController,
    label: 'AiEvalController',
    method: 'updateCase',
    action: 'dataset-update',
    module: 'ai-eval',
  },
  {
    controller: AiEvalController,
    label: 'AiEvalController',
    method: 'deleteCase',
    action: 'dataset-update',
    module: 'ai-eval',
  },
  {
    controller: AiEvalController,
    label: 'AiEvalController',
    method: 'startRun',
    action: 'run',
    module: 'ai-eval',
  },
  {
    controller: AiEvalController,
    label: 'AiEvalController',
    method: 'createExternalRun',
    action: 'run',
    module: 'ai-eval',
  },
  {
    controller: AiEvalController,
    label: 'AiEvalController',
    method: 'ingestExternalResults',
    action: 'run',
    module: 'ai-eval',
  },
  {
    controller: AiEvalController,
    label: 'AiEvalController',
    method: 'promoteRun',
    action: 'promote',
    module: 'ai-eval',
  },
  {
    controller: AiEvalController,
    label: 'AiEvalController',
    method: 'cancelRun',
    action: 'cancel',
    module: 'ai-eval',
  },
  {
    controller: AiEvalController,
    label: 'AiEvalController',
    method: 'setReleaseGateMode',
    action: 'set-release-gate-mode',
    module: 'ai-eval',
  },
  {
    controller: AiEvalController,
    label: 'AiEvalController',
    method: 'triggerKbRegression',
    action: 'run',
    module: 'ai-eval',
  },
  {
    controller: AnnotationQueueController,
    label: 'AnnotationQueueController',
    method: 'save',
    action: 'annotation-save',
    module: 'ai-eval',
  },
  {
    controller: AnnotationQueueController,
    label: 'AnnotationQueueController',
    method: 'remove',
    action: 'annotation-delete',
    module: 'ai-eval',
  },
  {
    controller: FlowVersioningController,
    label: 'FlowVersioningController',
    method: 'registerDefinition',
    action: 'register-definition',
    module: 'ai-flows',
  },
  {
    controller: FlowVersioningController,
    label: 'FlowVersioningController',
    method: 'bind',
    action: 'bind',
    module: 'ai-flows',
  },
  {
    controller: FlowVersioningController,
    label: 'FlowVersioningController',
    method: 'switch',
    action: 'switch',
    module: 'ai-flows',
  },
  {
    controller: FlowVersioningController,
    label: 'FlowVersioningController',
    method: 'rollbackDefinition',
    action: 'rollback',
    module: 'ai-flows',
  },
  {
    controller: FlowVersioningController,
    label: 'FlowVersioningController',
    method: 'rollbackState',
    action: 'rollback',
    module: 'ai-flows',
  },
  {
    controller: QueueMonitorController,
    label: 'QueueMonitorController',
    method: 'pauseQueue',
    action: 'pause',
    module: 'ai-queues',
  },
  {
    controller: QueueMonitorController,
    label: 'QueueMonitorController',
    method: 'resumeQueue',
    action: 'resume',
    module: 'ai-queues',
  },
  {
    controller: QueueMonitorController,
    label: 'QueueMonitorController',
    method: 'cleanQueue',
    action: 'clean',
    module: 'ai-queues',
  },
  {
    controller: QueueMonitorController,
    label: 'QueueMonitorController',
    method: 'replayAiJob',
    action: 'replay',
    module: 'ai-queues',
  },
  {
    controller: QueueMonitorController,
    label: 'QueueMonitorController',
    method: 'replayAiOutbox',
    action: 'replay',
    module: 'ai-queues',
  },
  {
    controller: AiMemoryAdminController,
    label: 'AiMemoryAdminController',
    method: 'deleteMemory',
    action: 'delete',
    module: 'ai-memory',
  },
  {
    controller: AiMemoryAdminController,
    label: 'AiMemoryAdminController',
    method: 'restoreMemory',
    action: 'restore',
    module: 'ai-memory',
  },
  {
    controller: AiMemoryAdminController,
    label: 'AiMemoryAdminController',
    method: 'deleteUserMemories',
    action: 'purge',
    module: 'ai-memory',
  },
  {
    controller: AiAnalysisController,
    label: 'AiAnalysisController',
    method: 'run',
    action: 'run-analysis',
    module: 'ai-ops-clusters',
  },
];

function metadataOf(target: WriteCase) {
  const handler = target.controller.prototype[target.method];
  expect(typeof handler).toBe('function');
  return Reflect.getMetadata(AUDIT_METADATA_KEY, handler as object);
}

function createInterceptor() {
  const record = jest.fn(async () => undefined);
  const interceptor = new AuditContextInterceptor(new Reflector(), {
    record,
  } as never);
  return { interceptor, record };
}

function createContext(handler: unknown, request: Record<string, unknown>) {
  return {
    getHandler: () => handler,
    getClass: () => class {},
    switchToHttp: () => ({ getRequest: () => request }),
  } as never;
}

describe('AI 写接口审计标注', () => {
  it.each(WRITE_CASES)('$label.$method 标注 module/action', (target) => {
    expect(metadataOf(target)).toMatchObject({
      module: target.module,
      action: target.action,
    });
  });
});

describe('AuditContextInterceptor 与写接口', () => {
  const admin = {
    user: { id: 'admin-1', role: 'ADMIN', username: 'alice' },
    params: { id: 'doc-1' },
    method: 'DELETE',
    route: { path: '/admin/rag/documents/:id' },
  };

  it('成功调用写一次基线审计，并携带 metadata 的 module/action', async () => {
    const { interceptor, record } = createInterceptor();
    const handler = Reflect.get(RagController.prototype, 'delete');

    await expect(
      lastValueFrom(
        interceptor.intercept(createContext(handler, admin), {
          handle: () => of({ id: 'doc-1' }),
        }),
      ),
    ).resolves.toEqual({ id: 'doc-1' });
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        module: 'knowledge-base',
        action: 'delete',
        target: 'doc-1',
      }),
    );
  });

  it.each(WRITE_CASES)('$label.$method 成功后恰好一条审计', async (target) => {
    const { interceptor, record } = createInterceptor();
    const handler = target.controller.prototype[target.method];
    const request = {
      user: { id: 'admin-1', role: 'ADMIN', username: 'alice' },
      method: 'POST',
      params: { id: 'target-1' },
      body: {},
      route: { path: '/admin/ai/write' },
    };

    await lastValueFrom(
      interceptor.intercept(createContext(handler, request), {
        handle: () => of({ ok: true }),
      }),
    );

    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        module: target.module,
        action: target.action,
      }),
    );
  });

  it.each(WRITE_CASES)(
    '$label.$method 403/400 拒绝路径不写审计',
    async (target) => {
      const { interceptor, record } = createInterceptor();
      const handler = target.controller.prototype[target.method];

      for (const error of [
        new ForbiddenException(),
        new BadRequestException(),
      ]) {
        await expect(
          lastValueFrom(
            interceptor.intercept(createContext(handler, admin), {
              handle: () => throwError(() => error),
            }),
          ),
        ).rejects.toBe(error);
      }

      expect(record).not.toHaveBeenCalled();
    },
  );

  it('服务层显式审计后置位 auditHandled，基线不重复', async () => {
    const { interceptor, record } = createInterceptor();
    const handler = Reflect.get(AiFeedbackController.prototype, 'update');

    await lastValueFrom(
      interceptor.intercept(createContext(handler, admin), {
        handle: () => {
          markAuditHandled();
          return of({ ok: true });
        },
      }),
    );

    expect(record).not.toHaveBeenCalled();
  });

  it('批量写接口一次请求只写一条聚合审计', async () => {
    const { interceptor, record } = createInterceptor();
    const handler = Reflect.get(KbCandidatesController.prototype, 'batch');
    const request = {
      user: { id: 'admin-1', role: 'ADMIN', username: 'alice' },
      method: 'POST',
      params: {},
      body: { ids: Array.from({ length: 50 }, (_, i) => `candidate-${i}`) },
      route: { path: '/admin/kb-candidates/batch' },
    };

    await lastValueFrom(
      interceptor.intercept(createContext(handler, request), {
        handle: () => of({ approved: 50 }),
      }),
    );

    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        module: 'ai-kb-candidates',
        action: 'batch-review',
      }),
    );
  });
});
