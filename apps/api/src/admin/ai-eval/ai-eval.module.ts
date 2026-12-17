import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { AiCustomerModule } from '@api/client/ai-customer/ai-customer.module';
import { AiCustomerService } from '@api/client/ai-customer/ai-customer.service';
import { createLLM } from '@api/client/ai-customer/graph/llm-factory';
import { CorpusFingerprintModule } from '@api/common/knowledge/corpus-fingerprint.module';
import { RedisLockModule } from '@api/common/redis/redis-lock.module';
import { OperationLogModule } from '../operation-log/operation-log.module';
import { RagModule } from '@api/admin/rag/rag.module';
import { RagService } from '@api/admin/rag/rag.service';
import { AiEvalController } from './ai-eval.controller';
import { EvalReportsController } from './eval-reports.controller';
import { AnnotationQueueController } from './annotation-queue.controller';
import { AnnotationQueueService } from './annotation-queue.service';
import { EvalReportsService } from './eval-reports.service';
import { AiEvalJudgeService } from './ai-eval-judge.service';
import { AiEvalUserSimulatorService } from './ai-eval-user-simulator.service';
import {
  AI_EVAL_LIVE_AI,
  AiEvalDatasetService,
  EVAL_JUDGE_EVIDENCE_RAG,
} from './ai-eval-dataset.service';
import { AI_EVAL_QUEUE } from './ai-eval.queue';
import { AiEvalProcessor } from './ai-eval.processor';
import {
  EvalConsumerStatusLogger,
  isEvalConsumerEnabled,
} from './ai-eval-executor';
import { AiEvalRunSweepTask } from './ai-eval-run-sweep.task';
import { AiEvalJudgeAttemptService } from './ai-eval-judge-attempt.service';
import { AiEvalJudgeAttemptRetentionTask } from './ai-eval-judge-attempt-retention.task';
import { GithubActionsClient } from './github-actions.client';
import { KbRegressionTriggerService } from './kb-regression-trigger.service';
import { KbRegressionTriggerTask } from './kb-regression-trigger.task';
import { ReleaseManifestService } from './release-manifest.service';
import { EvalConfigSeedService } from './eval-config-seed.service';
import { EvalConfigController } from './eval-config.controller';
import { EvalEvaluatorService } from './eval-evaluator.service';
import { EvalRuleService } from './eval-rule.service';
import { EvalScoreService } from './eval-score.service';
import { EvalDatasetVersionService } from './eval-dataset-version.service';
import { EvalVariableMappingService } from './eval-variable-mapping.service';
import { EvalRuleDispatchService } from './eval-rule-dispatch.service';
import {
  EvalJudgeInvoker,
  EVAL_JUDGE_MODEL_FACTORY,
} from './eval-judge-invoker';
import { EvalAssignmentJudgeService } from './eval-assignment-judge.service';

@Module({
  // LIVE 模式直接复用真实客服 graph；AiCustomerModule 在 AppModule 中已是单例。
  imports: [
    AiCustomerModule,
    CorpusFingerprintModule,
    RedisLockModule,
    OperationLogModule,
    RagModule,
    BullModule.registerQueue({ name: AI_EVAL_QUEUE }),
  ],
  controllers: [
    AiEvalController,
    EvalReportsController,
    AnnotationQueueController,
    EvalConfigController,
  ],
  exports: [AiEvalDatasetService],
  providers: [
    AiEvalJudgeService,
    AiEvalUserSimulatorService,
    AiEvalDatasetService,
    EvalReportsService,
    AnnotationQueueService,
    // 消费者开关：设 AI_EVAL_CONSUMER_ENABLED=false 的进程不注册 worker，
    // 避免宿主机 dev-api 与容器抢同一个 AI_EVAL_QUEUE。
    ...(isEvalConsumerEnabled() ? [AiEvalProcessor] : []),
    // 启动时播报消费者状态（ENABLED/DISABLED/裸机警告）。
    EvalConsumerStatusLogger,
    AiEvalRunSweepTask,
    AiEvalJudgeAttemptService,
    AiEvalJudgeAttemptRetentionTask,
    GithubActionsClient,
    KbRegressionTriggerService,
    KbRegressionTriggerTask,
    ReleaseManifestService,
    EvalConfigSeedService,
    EvalEvaluatorService,
    EvalRuleService,
    EvalScoreService,
    EvalDatasetVersionService,
    EvalVariableMappingService,
    EvalRuleDispatchService,
    EvalJudgeInvoker,
    {
      provide: EVAL_JUDGE_MODEL_FACTORY,
      useValue: createLLM,
    },
    EvalAssignmentJudgeService,
    {
      provide: AI_EVAL_LIVE_AI,
      useFactory: (aiCustomer: AiCustomerService) => aiCustomer,
      inject: [AiCustomerService],
    },
    {
      provide: EVAL_JUDGE_EVIDENCE_RAG,
      useFactory: (rag: RagService) => rag,
      inject: [RagService],
    },
  ],
})
export class AiEvalModule {}
