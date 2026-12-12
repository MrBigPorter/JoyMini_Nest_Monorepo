import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { AiCustomerModule } from '@api/client/ai-customer/ai-customer.module';
import { AiCustomerService } from '@api/client/ai-customer/ai-customer.service';
import { CorpusFingerprintModule } from '@api/common/knowledge/corpus-fingerprint.module';
import { RedisLockModule } from '@api/common/redis/redis-lock.module';
import { OperationLogModule } from '../operation-log/operation-log.module';
import { AiEvalController } from './ai-eval.controller';
import { EvalReportsController } from './eval-reports.controller';
import { AnnotationQueueController } from './annotation-queue.controller';
import { AnnotationQueueService } from './annotation-queue.service';
import { EvalReportsService } from './eval-reports.service';
import { AiEvalJudgeService } from './ai-eval-judge.service';
import {
  AI_EVAL_LIVE_AI,
  AiEvalDatasetService,
} from './ai-eval-dataset.service';
import { AI_EVAL_QUEUE } from './ai-eval.queue';
import { AiEvalProcessor } from './ai-eval.processor';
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
import { EvalJudgeInvoker } from './eval-judge-invoker';
import { EvalAssignmentJudgeService } from './eval-assignment-judge.service';

@Module({
  // LIVE 模式直接复用真实客服 graph；AiCustomerModule 在 AppModule 中已是单例。
  imports: [
    AiCustomerModule,
    CorpusFingerprintModule,
    RedisLockModule,
    OperationLogModule,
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
    AiEvalDatasetService,
    EvalReportsService,
    AnnotationQueueService,
    AiEvalProcessor,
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
    EvalAssignmentJudgeService,
    {
      provide: AI_EVAL_LIVE_AI,
      useFactory: (aiCustomer: AiCustomerService) => aiCustomer,
      inject: [AiCustomerService],
    },
  ],
})
export class AiEvalModule {}
