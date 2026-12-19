import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MeilisearchService } from '@api/common/meilisearch/meilisearch.service';
import axios from 'axios';

export interface ServiceHealth {
  name: string;
  available: boolean;
  label: string;
  description: string;
  details?: Record<string, any>;
}

@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly meilisearchService: MeilisearchService,
  ) {}

  async checkAll(): Promise<ServiceHealth[]> {
    const [jina, deepseekLlm, unstructured, meilisearch] = await Promise.all([
      this.checkJina(),
      this.checkDeepSeekLLM(),
      this.checkUnstructured(),
      this.checkMeilisearch(),
    ]);
    return [jina, deepseekLlm, unstructured, meilisearch];
  }

  /**
   * 检查 Jina AI 线上服务
   * 用于: Reranker（jina-reranker-v3）；embedding 由 InfinityProvider(bge-m3) 负责
   * URL: https://api.jina.ai
   */
  private async checkJina(): Promise<ServiceHealth> {
    const apiKey = this.configService.get<string>('JINA_API_KEY', '');
    if (!apiKey) {
      return {
        name: 'jina',
        available: false,
        label: 'Jina AI',
        description: 'Reranker',
        details: { error: 'JINA_API_KEY not configured' },
      };
    }
    try {
      const res = await axios.post(
        'https://api.jina.ai/v1/rerank',
        {
          model: 'jina-reranker-v3',
          query: 'health check',
          documents: ['ok'],
        },
        {
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          timeout: 10000,
        },
      );
      const ok = Array.isArray(res.data?.results);
      return {
        name: 'jina',
        available: ok,
        label: 'Jina AI',
        description: 'Reranker',
        details: {
          status: ok ? 'healthy' : 'unexpected_response',
          apiKeySuffix: apiKey.slice(-4),
        },
      };
    } catch (err: any) {
      return {
        name: 'jina',
        available: false,
        label: 'Jina AI',
        description: 'Reranker',
        details: { error: err.message, hint: 'check JINA_API_KEY' },
      };
    }
  }

  /**
   * 检查 Lightweight Embeddings（备选，当前未使用）
   * 如需切回，取消注释并注释掉上面的 checkJina
   */
  // private async checkLightweightEmbeddings(): Promise<ServiceHealth> {
  //   try {
  //     const res = await axios.post(
  //       'https://lamhieu-lightweight-embeddings.hf.space/v1/embeddings',
  //       { model: 'bge-m3', input: 'health check' },
  //       { headers: { 'Content-Type': 'application/json' }, timeout: 10000 },
  //     );
  //     const ok = !!res.data?.data?.[0]?.embedding;
  //     return {
  //       name: 'lightweight-embeddings',
  //       available: ok,
  //       label: 'Lightweight Embeddings',
  //       description: 'Embedding + Reranker (free tier)',
  //       details: { status: ok ? 'healthy' : 'unexpected_response', model: 'bge-m3' },
  //     };
  //   } catch (err: any) {
  //     return {
  //       name: 'lightweight-embeddings',
  //       available: false,
  //       label: 'Lightweight Embeddings',
  //       description: 'Embedding + Reranker (free tier)',
  //       details: { error: err.message },
  //     };
  //   }
  // }

  /**
   * 检查 DeepSeek API（LLM 文本生成）
   * 用于: Agent 推理 + 对话生成
   * URL: 从环境变量读取（默认 https://api.deepseek.com）
   */
  private async checkDeepSeekLLM(): Promise<ServiceHealth> {
    const url =
      this.configService.get<string>('AI_OLLAMA_BASE_URL') ||
      'https://api.deepseek.com';
    try {
      await axios.get(url, { timeout: 3000 });
      return {
        name: 'deepseek',
        available: true,
        label: 'DeepSeek',
        description: 'LLM (Text Generation)',
        details: { url },
      };
    } catch {
      return {
        name: 'deepseek',
        available: false,
        label: 'DeepSeek',
        description: 'LLM (Text Generation)',
        details: { error: 'Connection failed', url },
      };
    }
  }

  private async checkUnstructured(): Promise<ServiceHealth> {
    const url =
      this.configService.get<string>('UNSTRUCTURED_URL') ||
      'http://joymini-unstructured:8000';
    try {
      await axios.get(url, { timeout: 3000 });
      return {
        name: 'unstructured',
        available: true,
        label: 'Unstructured',
        description: 'PDF Parser (OCR/Table/Multicolumn)',
        details: { url },
      };
    } catch (err: any) {
      const isRunning =
        err.code !== 'ECONNREFUSED' && err.code !== 'ECONNABORTED';
      return {
        name: 'unstructured',
        available: isRunning,
        label: 'Unstructured',
        description: 'PDF Parser (OCR/Table/Multicolumn)',
        details: isRunning
          ? { url, note: 'running (no standard health endpoint)' }
          : {
              error: 'Not started',
              hint: 'make start-unstructured',
              url,
            },
      };
    }
  }

  private async checkMeilisearch(): Promise<ServiceHealth> {
    try {
      const available = this.meilisearchService.isAvailable;
      return {
        name: 'meilisearch',
        available,
        label: 'Meilisearch',
        description: 'BM25 Keyword Search',
        details: { available },
      };
    } catch {
      return {
        name: 'meilisearch',
        available: false,
        label: 'Meilisearch',
        description: 'BM25 Keyword Search',
        details: { error: 'Unavailable' },
      };
    }
  }

  /**
   * ⏸️ Infinity Rerank 健康检查（已迁移到 Jina AI）
   * 保留代码供切回时使用
   */
  // private async checkInfinity(): Promise<ServiceHealth> {
  //   const url =
  //     this.configService.get<string>('RERANK_BASE_URL') ||
  //     'http://joymini-infinity:7997';
  //   try {
  //     await axios.get(`${url}/health`, { timeout: 3000 });
  //     return {
  //       name: 'infinity',
  //       available: true,
  //       label: 'Infinity',
  //       description: 'Rerank (bge-reranker-v2-m3)',
  //       details: { url },
  //     };
  //   } catch {
  //     return {
  //       name: 'infinity',
  //       available: false,
  //       label: 'Infinity',
  //       description: 'Rerank (bge-reranker-v2-m3)',
  //       details: {
  //         error: 'Not started',
  //         hint: 'make start-infinity',
  //         url,
  //       },
  //     };
  //   }
  // }
}
