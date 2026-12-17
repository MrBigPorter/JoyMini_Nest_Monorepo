import { Module } from '@nestjs/common';
import { PrismaModule } from '@api/common/prisma/prisma.module';
import { CorpusFingerprintModule } from '@api/common/knowledge/corpus-fingerprint.module';
import { UploadModule } from '@api/common/upload/upload.module';
import { RagController } from './rag.controller';
import { RagService } from './rag.service';
import { RagSyncService } from './rag-sync.service';
import { RagFileValidationService } from './rag-file-validation.service';
import { RagDocumentVersionService } from './rag-document-version.service';
import { RagChunkService } from './rag-chunk.service';
import { DocumentPersistenceService } from './document-persistence.service';
import { RagEmbeddingService } from './rag-embedding.service';
import { RagEmbeddingQueueModule } from './rag-embedding-queue.module';
import { RagQualityService } from './rag-quality.service';
import { RagVersionPurgeTask } from './rag-version-purge.task';
import { RagRecycleService } from './rag-recycle.service';
import { RagRetrievalService } from '@api/client/ai-customer/knowledge/rag-retrieval.service';
import { RagQueryRouterService } from '@api/client/ai-customer/knowledge/rag-query-router.service';
import { RagFaithfulnessService } from './rag-faithfulness.service';
import { KnowledgeDomainService } from './knowledge-domain.service';

@Module({
  imports: [
    PrismaModule,
    RagEmbeddingQueueModule,
    UploadModule,
    CorpusFingerprintModule,
  ],
  controllers: [RagController],
  providers: [
    RagService,
    RagSyncService,
    RagFileValidationService,
    RagDocumentVersionService,
    RagChunkService,
    DocumentPersistenceService,
    RagEmbeddingService,
    RagQualityService,
    RagVersionPurgeTask,
    RagRecycleService,
    // 管理端检索调试/评测用；AiService / MeilisearchService 是全局模块
    RagRetrievalService,
    // 独立 provider：管理端这份检索实例也要能判 broad，
    // 与 AiCustomerModule 里的路由实例各自缓存目录，互不影响。
    RagQueryRouterService,
    RagFaithfulnessService,
    KnowledgeDomainService,
  ],
  exports: [
    RagService,
    RagChunkService,
    RagEmbeddingService,
    RagQualityService,
    KnowledgeDomainService,
  ],
})
export class RagModule {}
