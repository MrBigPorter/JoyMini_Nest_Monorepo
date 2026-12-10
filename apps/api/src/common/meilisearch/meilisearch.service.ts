import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Meilisearch } from 'meilisearch';

// =============================================================================
// Meilisearch 服务 — BM25 关键词搜索引擎
// =============================================================================
//
// 🏪 餐厅类比
// =============================================================================
// 整个 AI 知识库就像一家餐厅的后厨：
//
//   PostgreSQL (pgvector) = 食材仓库（按食材编号找）
//     你要取款 → 仓库管理员想一想 → "取款 ≈ withdrawal" → 到 withdrawal 区找
//     → 这是语义搜索（向量匹配），像人一样"理解"你的意思
//
//   Meilisearch (BM25)   = 菜单索引本（按菜名翻）
//     你要 ₱15 → 直接翻索引本 → "₱15" → 第3页 GCash withdrawal
//     → 这是关键词搜索（精确匹配），像字典一样"翻"到你的词
//
//   ILIKE (备用)          = 在后厨翻箱倒柜找
//     实在找不到 → 每个角落翻一遍
//     → 这是全表扫描（最慢但一定找到）
//
// ────────────────
//
// Meilisearch 就是那本"菜单索引本"。
// 你把每道菜（chunk 原文）登记上去，它自动编好目录（倒排索引）。
// 客人点菜时一翻就找到了，不需要去仓库里翻食材。
//
// =============================================================================

/**
 * Meilisearch 服务
 * =================
 *
 * 翻译成人话:
 *   这是一个"关键词搜索工具"。你把文档存进去，它帮你建好索引，
 *   以后搜关键词就能秒级找到匹配的段落。
 *
 * 为什么需要它?
 *   pgvector（语义搜索）能理解"取钱 → withdrawal"的跨语言关系，
 *   但它搞不定精确匹配——比如搜"₱15"它分不清和"₱25"的差别。
 *   Meilisearch 正好补上这个短板：搜"₱15"就精确命中"₱15"。
 *
 * 和 pgvector 的分工:
 *   pgvector  = 理解意思（"怎么拿回我的钱" → Withdrawal Guide）✅
 *   Meilisearch = 精确匹配（"₱15"、"TSHIRT-001"、"订单#123"）✅
 *
 * 如果 Meilisearch 连不上会怎样?
 *   不会崩。所有方法都有 try-catch，失败了返回空数组，
 *   上游 RagRetrievalService 会自动跳到下一层（ILIKE 搜索）。
 *   只是搜索精确度下降，功能不受影响。
 */
@Injectable()
export class MeilisearchService implements OnModuleInit {
  private readonly logger = new Logger(MeilisearchService.name);

  /**
   * Meilisearch 客户端
   * 连不上时为 null，后续所有方法都会跳过
   */
  private client: Meilisearch | null = null;

  /** Meilisearch 服务地址（Docker 内部域名） */
  private readonly meiliUrl: string;

  /** 访问密钥（相当于数据库密码） */
  private readonly masterKey: string;

  /**
   * 索引名称
   *
   * 翻译成人话:
   *   相当于 PostgreSQL 的"表名"。
   *   我们把知识库的 chunk 都存在这个"表"里。
   */
  private readonly indexName = 'document_chunks';

  /**
   * 章节摘要索引：broad 模式按 aspect 召回的单元。
   * 只放 headingPath / title / summary / keywords，不放正文——
   * 正文由 chunk 索引负责，两个索引各查一遍、不互相污染。
   */
  private readonly sectionIndexName = 'document_sections';

  constructor(private readonly configService: ConfigService) {
    this.meiliUrl =
      this.configService.get<string>('MEILISEARCH_URL') ||
      'http://joymini-meilisearch:7700';
    this.masterKey =
      this.configService.get<string>('MEILISEARCH_MASTER_KEY') || '';
  }

  /**
   * 启动时自动连接 Meilisearch
   *
   * 做什么:
   *   1. 创建客户端，连上 Meilisearch 服务
   *   2. 检查 document_chunks "表"是否存在
   *   3. 不存在就自动创建并配好搜索/过滤字段
   *
   * 连不上会怎样:
   *   只打一行警告日志，不影响应用启动。
   *   client 设为 null，后续搜索自动跳过。
   */
  async onModuleInit() {
    try {
      this.client = new Meilisearch({
        host: this.meiliUrl,
        apiKey: this.masterKey,
      });

      // 测试连接
      const health = await this.client.health();
      this.logger.log(
        `✅ Connected to Meilisearch at ${this.meiliUrl} (status: ${health.status})`,
      );

      // 确保索引存在并配置
      await this.ensureIndex();
      await this.ensureSectionIndex();
      await this.ensureIntentExamplesIndex();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(
        `⚠️  Meilisearch not available at ${this.meiliUrl}: ${message}`,
      );
      this.logger.warn(
        '  → BM25 search will be skipped, falling back to ILIKE',
      );
      this.client = null;
    }
  }

  // ===========================================================================
  // 初始化配置（建表 + 配索引）
  // ===========================================================================
  //
  // 翻译成人话:
  //   就像开餐厅前先准备好菜单索引本：
  //   1. 买一本空白的本子（创建索引）
  //   2. 决定按什么方式查：按菜名（content）和按分类（title）
  //      → searchableAttributes
  //   3. 决定可以按什么筛选：川菜/粤菜（domain）、价格等级（priority）
  //      → filterableAttributes
  // ===========================================================================

  /**
   * 确保索引存在并配置好搜索/过滤字段
   *
   * 流程:
   *   1. 检查 document_chunks 索引是否存在
   *   2. 不存在 → 自动创建（插入一条假数据触发建索引，然后删掉）
   *   3. 配置 searchableAttributes — 搜索时在哪些字段里找
   *   4. 配置 filterableAttributes — 搜索时可以按哪些字段过滤
   *
   * 类比:
   *   就像买一本新的菜单索引本，先画好目录结构：
   *   - 按"菜名"和"分类"两个维度查（searchable）
   *   - 可以按"菜系"、"价格"来筛选（filterable）
   */
  private async ensureIndex(): Promise<void> {
    if (!this.client) return;

    try {
      // searchableAttributes 顺序即权重：标题与章节路径最能说明
      // 「这段在讲什么」，正文放最后，避免长 body 把标题命中淹没。
      // keywords 是双语的（如「退货邮费」），中文 query 靠它命中英文正文。
      //
      // synonyms 是查询期展开，不改索引词项；停用词刻意不配——
      // Meili 的 stopWords 会同时从索引里删字，违反「英文检索不退化」，
      // 停用词只在服务端归一化查询时处理。
      await this.ensureIndexSettings(
        this.indexName,
        {
          searchableAttributes: ['title', 'keywords', 'headingPath', 'content'],
          filterableAttributes: [
            'domain',
            'docId',
            'documentId',
            'chunkIndex',
            'priority',
            'contentType',
            'keywords',
            'locale',
            'isActive',
            // 版本切换：检索固定过滤 isActiveVersion = true；documentVersion 用于清理旧版本
            'documentVersion',
            'isActiveVersion',
            // 章节级索引：按 section 聚合候选、按节过滤
            'sectionId',
            'sectionIndex',
          ],
          sortableAttributes: ['chunkIndex'],
          synonyms: {
            rules: ['policy', 'patakaran'],
            policy: ['rules', 'patakaran'],
            patakaran: ['rules', 'policy'],
            appeal: ['dispute', 'apela'],
            dispute: ['appeal', 'apela'],
            apela: ['appeal', 'dispute'],
            penalty: ['parusa'],
            parusa: ['penalty'],
            shipping: ['delivery', 'pagpapadala'],
            delivery: ['shipping', 'pagpapadala'],
            pagpapadala: ['shipping', 'delivery'],
            refund: ['return'],
            return: ['refund'],
          },
          typoTolerance: { disableOnNumbers: true },
        },
        'title, keywords, headingPath, content',
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`[ensureIndex] Failed to configure index: ${message}`);
    }
  }

  /**
   * 章节摘要索引。与 chunk 索引共用「取或建 + 一次 updateSettings」逻辑，
   * 保证多实例启动时设置收敛方式完全一致。
   */
  private async ensureSectionIndex(): Promise<void> {
    if (!this.client) return;

    try {
      await this.ensureIndexSettings(
        this.sectionIndexName,
        {
          // summary 是短文本，放第一位让泛问直接命中摘要语义；
          // headingPath 保留章节指向，title / keywords 提供文档级线索。
          searchableAttributes: ['headingPath', 'title', 'summary', 'keywords'],
          filterableAttributes: [
            'domain',
            'docId',
            'documentId',
            'documentVersion',
            'isActiveVersion',
            'sectionIndex',
            'priority',
            'contentType',
            'locale',
            'isActive',
          ],
          sortableAttributes: ['sectionIndex'],
          synonyms: {
            rules: ['policy', 'patakaran'],
            policy: ['rules', 'patakaran'],
            patakaran: ['rules', 'policy'],
            appeal: ['dispute', 'apela'],
            dispute: ['appeal', 'apela'],
            apela: ['appeal', 'dispute'],
            penalty: ['parusa'],
            parusa: ['penalty'],
            shipping: ['delivery', 'pagpapadala'],
            delivery: ['shipping', 'pagpapadala'],
            pagpapadala: ['shipping', 'delivery'],
            refund: ['return'],
            return: ['refund'],
          },
          typoTolerance: { disableOnNumbers: true },
        },
        'headingPath, title, summary, keywords',
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(
        `[ensureSectionIndex] Failed to configure index: ${message}`,
      );
    }
  }

  /**
   * 通用「取或建索引 + 一次性 updateSettings」。
   *
   * 为什么合并成一次 updateSettings？
   *   多次 update* 会拆成多个异步任务，多实例同时启动时任务交错，
   *   收敛结果依赖提交顺序。单次提交只有一个任务，重复执行结果一致。
   */
  private async ensureIndexSettings(
    indexName: string,
    settings: Record<string, unknown>,
    searchableLabel: string,
  ): Promise<void> {
    if (!this.client) return;

    const index = this.client.index(indexName);

    try {
      await index.getRawInfo();
      this.logger.debug(`Index "${indexName}" already exists`);
    } catch {
      // Meilisearch 没有单独的 CREATE：插一条再删掉即可建索引。
      await index.addDocuments([{ id: '__init__' }]);
      await index.deleteDocument('__init__');
      this.logger.log(`✅ Created index "${indexName}" in Meilisearch`);
    }

    const settingsTask = await index.updateSettings(settings);
    // 等设置任务真正落地：多实例并发写同一份设置时，任务会串行执行，
    // 这里等到完成就保证后续检索看到的是收敛后的配置。
    await this.waitForTask(settingsTask);

    this.logger.log(
      `✅ Configured index "${indexName}" (searchable: ${searchableLabel})`,
    );
  }

  /**
   * 等待索引/设置任务落地。测试替身可以没有 tasks，缺失时直接跳过；
   * 真实客户端必须等，否则启动后立刻检索可能看到旧设置。
   */
  private async waitForTask(task?: { taskUid?: number }): Promise<void> {
    const taskUid = task?.taskUid;
    const tasks = (this.client as any)?.tasks;
    if (taskUid === undefined || typeof tasks?.waitForTask !== 'function') {
      return;
    }
    await tasks.waitForTask(taskUid);
  }

  /**
   * 确保 intent_examples 索引存在并配置
   *
   * 用于 IntentClassifier 的 BM25 关键词搜索。
   * 索引字段: text（搜索）、domain（返回）。
   */
  private async ensureIntentExamplesIndex(): Promise<void> {
    if (!this.client) return;

    const indexName = 'intent_examples';

    try {
      const index = this.client.index(indexName);

      // 检查索引是否存在，不存在则创建
      try {
        await index.getRawInfo();
        this.logger.debug(`Index "${indexName}" already exists`);
      } catch {
        await index.addDocuments([{ id: '__init__' }]);
        await index.deleteDocument('__init__');
        this.logger.log(`✅ Created index "${indexName}" in Meilisearch`);
      }

      // 配置搜索字段
      await index.updateSearchableAttributes(['text']);

      // 配置过滤字段
      await index.updateFilterableAttributes(['domain']);

      this.logger.log(
        `✅ Configured index "${indexName}" (searchable: text; filterable: domain)`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`[ensureIntentExamplesIndex] Failed: ${message}`);
    }
  }

  // ===========================================================================
  // BM25 搜索（查）
  // ===========================================================================
  //
  // 翻译成人话:
  //   客人说"我要找₱15" → 你翻菜单索引本 → 找到"₱15 → GCash withdrawal"
  //   → 把结果告诉客人
  //
  // Meilisearch 内部做了什么:
  //   1. 分词：把"₱15"拆成单个词
  //   2. 查倒排索引：找到所有含"₱15"的文档
  //   3. BM25 算分：根据词频、文档长度算相关度
  //   4. 按分数降序排列，返回 TOP-N
  // ===========================================================================

  /**
   * BM25 关键词搜索
   *
   * 做什么:
   *   在 Meilisearch 里搜关键词，返回匹配的 chunk 列表。
   *
   * 怎么搜:
   *   - 在 content 和 title 两个字段里同时搜
   *   - Meilisearch 自动分词、BM25 算分
   *   - 可以按 domain 过滤（比如只看 wallet 域的文档）
   *
   * 类比:
   *   客人说"有没有关于 withdrawal 的内容"
   *   → 你在菜单索引本的 content 和 title 里找 "withdrawal"
   *   → 找到 5 条结果，按相关度排好
   *   → 如果客人说"只看钱包相关"，你就只翻 wallet 那一页
   *
   * @param query  用户输入的问题（如 "取款手续费"）
   * @param domain 可选，只搜某个域（如 'wallet'）
   * @param topK   返回几条结果（默认 5）
   * @returns 匹配的 chunk 数组，按 BM25 分数降序
   */
  async searchChunks(
    query: string,
    domain?: string,
    topK: number = 5,
  ): Promise<
    Array<{
      chunkId: string;
      chunkIndex: number;
      content: string;
      /** 章节字段；旧版索引里的分块可能为空 */
      sectionId?: string;
      sectionIndex?: number;
      headingPath?: string;
      documentId: string;
      title: string;
      domain: string;
      docId: string;
      keywords: string[];
      priority: string;
      contentType: string;
      score: number;
    }>
  > {
    // Meilisearch 连不上 → 返回空，让上层降级
    if (!this.client) return [];

    try {
      // 拿 document_chunks 这个"表"
      const index = this.client.index(this.indexName);

      // 构建过滤条件
      // 相当于 SQL 的 WHERE 子句
      // isActiveVersion 是版本切换的开关：新版本 chunk 入库时是 false，
      // 过门切换时才翻成 true。检索只认 true 的那一版。
      const filterParts: string[] = ['isActiveVersion = true'];
      if (domain) {
        filterParts.push(`domain = "${domain}"`);
      }

      const searchParams: any = {
        limit: topK,
        filter: filterParts,
        // 顺序即权重：标题与章节路径先于正文。keywords 是双语关键词，
        // 中文 query 靠它命中英文正文；headingPath 让「处罚表在哪一节」这类
        // 带章节指向的问句也能命中。
        attributesToSearchOn: ['title', 'keywords', 'headingPath', 'content'],
        // last：允许最后一个查询词不命中，菲语/口语问句不会因为一个助词整句落空。
        matchingStrategy: 'last',
        // 只有打开才返回 _rankingScore；否则命中分恒为 0，无法校准门卫。
        showRankingScore: true,
      };

      // 调用 Meilisearch API 搜索
      // 底层发的是: POST /indexes/document_chunks/search
      const response = await index.search(query, searchParams);

      const hits = response.hits || [];
      if (hits.length === 0) return [];

      this.logger.log(
        `[Meili BM25] ${hits.length} chunks match (top score: ${typeof hits[0]._rankingScore === 'number' ? hits[0]._rankingScore.toFixed(4) : 'N/A'})`,
      );

      // 把 Meilisearch 返回的结果转成我们系统统一的格式
      return hits.map((hit: any) => ({
        chunkId: hit.chunkId || '',
        chunkIndex: typeof hit.chunkIndex === 'number' ? hit.chunkIndex : 0,
        content: hit.content || '',
        sectionId: hit.sectionId ?? undefined,
        sectionIndex:
          typeof hit.sectionIndex === 'number' ? hit.sectionIndex : undefined,
        headingPath: hit.headingPath ?? undefined,
        documentId: hit.documentId || '',
        title: hit.title || '',
        domain: hit.domain || '',
        docId: hit.docId || '',
        keywords: Array.isArray(hit.keywords) ? hit.keywords : [],
        priority: hit.priority || '',
        contentType: hit.contentType || '',
        // _rankingScore 是 Meilisearch 的 BM25 分数
        score: typeof hit._rankingScore === 'number' ? hit._rankingScore : 0,
      }));
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`[Meili BM25] Search failed: ${message}`);
      return [];
    }
  }

  /**
   * BM25 关键词搜索 intent_examples 索引
   *
   * 用于 IntentClassifier 的混合评分（BM25 + pgvector）。
   * 在 intent_examples 索引的 text 字段中搜索，返回匹配的 domain 和 BM25 分数。
   *
   * @param query 用户输入
   * @param limit 返回条数（默认 10）
   * @returns 匹配的 domain 列表，按 BM25 分数降序
   */
  async searchIntentExamples(
    query: string,
    limit: number = 10,
  ): Promise<{ domain: string; score: number }[]> {
    if (!this.client) return [];

    try {
      const index = this.client.index('intent_examples');
      const t0 = Date.now();
      const response = await index.search(query, { limit });
      const elapsed = Date.now() - t0;

      const hits = response.hits || [];
      this.logger.log(
        `[Meili Intent] search ${query.length} chars took ${elapsed}ms, estimatedTotalHits=${response.estimatedTotalHits}, hits=${hits.length}`,
      );
      // Position-based scoring: Meilisearch JS client doesn't expose _rankingScore.
      // Since results are sorted by BM25 relevance, top hit = 1.0, decreasing linearly.
      return hits.map((hit: any, i: number) => ({
        domain: hit.domain as string,
        score: hits.length > 1 ? 1.0 - (i / (hits.length - 1)) * 0.5 : 1.0,
      }));
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`[Meili Intent] Search failed: ${message}`);

      return [];
    }
  }

  /**
   * 批量索引 intent_examples 到 Meilisearch
   *
   * 在管理后台更新意图例句后调用，替换指定 domain 的全部索引数据。
   * 先删除该 domain 的旧数据，再写入新数据。
   *
   * @param domain 业务域名称（如 'kyc', 'order'）
   * @param texts 例句文本列表
   */
  async indexIntentExamples(domain: string, texts: string[]): Promise<void> {
    if (!this.client) return;

    try {
      const index = this.client.index('intent_examples');

      // 删除该 domain 的旧索引数据。
      //
      // 不能用 `deleteDocuments({ filter: 'domain = ...' })`：
      // 需要先把 domain 配成 filterable attribute，否则会抛错并被下面的
      // catch 静默吞掉 —— 旧文档留在索引里，BM25 会继续命中已删除的句子。
      // 文档 id 是 `${domain}_${index}`，直接按 id 批量删除最稳。
      // 上限 200 与 UpdateIntentExamplesDto 的 ArrayMaxSize 对齐。
      const staleIds = Array.from({ length: 200 }, (_, i) => `${domain}_${i}`);
      try {
        await index.deleteDocuments(staleIds);
      } catch {
        // 索引为空时忽略
      }

      // 写入新数据
      if (texts.length > 0) {
        const documents = texts.map((text, i) => ({
          id: `${domain}_${i}`,
          domain,
          text,
        }));
        await index.addDocuments(documents);
        this.logger.log(
          `[indexIntentExamples] Indexed ${texts.length} examples for domain "${domain}"`,
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`[indexIntentExamples] Failed: ${message}`);
    }
  }

  // ===========================================================================
  // 数据同步（增删改）
  // ===========================================================================
  //
  // 当知识库上传/更新文档时，需要同步到 Meilisearch。
  // 这些方法在 RagEmbeddingService 里被调用。
  //
  // 流程:
  //   upload → chunkText → generateEmbedding → UPDATE pgvector
  //                                           → indexChunk (Meilisearch)  ← 这
  // ===========================================================================

  /**
   * 存入一个 chunk 到 Meilisearch
   *
   * 做什么:
   *   把一个 chunk 的原文存到 Meilisearch 里。
   *   Meilisearch 收到后会自动分词、建倒排索引。
   *
   * 什么时候调用:
   *   在 embedding 生成之后调用。
   *   每个 chunk 向量化成功后立刻调用这个方法。
   *
   * 类比:
   *   新写了一页菜单内容，抄到菜单索引本上：
   *   "GCash withdrawal fee is ₱15" → Meilisearch 自动编好目录
   *   以后搜"₱15"就能找到了。
   *
   * 存的是什么:
   *   - 不是向量（向量在 pgvector 里）
   *   - 是 chunk 原文（Meilisearch 自己分词建索引）
   *
   * @param data chunk 的所有信息（原文 + 元数据）
   */
  async indexChunk(data: {
    chunkId: string;
    chunkIndex: number;
    content: string;
    documentId: string;
    title: string;
    domain: string;
    docId: string;
    keywords: string[];
    priority: string;
    contentType: string;
    locale: string;
    isActive: boolean;
    /** 所属章节 id / 序号 / 标题路径；旧版切分缺省为空 */
    sectionId?: string | null;
    sectionIndex?: number | null;
    headingPath?: string | null;
    /** 该 chunk 来自文档的哪个版本（用于清理旧版本） */
    documentVersion?: number;
    /**
     * 是否为当前对外版本。检索固定过滤 isActiveVersion = true。
     * 缺省 true：老调用点在引入版本切换前保持原行为。
     */
    isActiveVersion?: boolean;
  }): Promise<void> {
    // Meilisearch 连不上 → 必须抛。静默返回会让调用方 successCount++、
    // 文档被标 indexed，而 Meili 里根本没有这条内容，门就撒谎了。
    if (!this.client) {
      this.logger.error(
        `[indexChunk] Meilisearch client unavailable; chunk ${data.chunkId} not indexed`,
      );
      throw new Error('Meilisearch client unavailable');
    }

    try {
      const index = this.client.index(this.indexName);
      // Meilisearch 强制要求每个文档有个 id 字段作为主键
      // 我们用 chunkId 作为 id
      const task = await index.addDocuments([
        {
          id: data.chunkId,
          chunkId: data.chunkId,
          chunkIndex: data.chunkIndex,
          content: data.content,
          documentId: data.documentId,
          title: data.title,
          domain: data.domain,
          docId: data.docId,
          keywords: data.keywords,
          priority: data.priority,
          contentType: data.contentType,
          locale: data.locale,
          isActive: data.isActive,
          sectionId: data.sectionId ?? null,
          sectionIndex: data.sectionIndex ?? null,
          headingPath: data.headingPath ?? null,
          documentVersion: data.documentVersion ?? 1,
          isActiveVersion: data.isActiveVersion ?? true,
        },
      ]);

      // addDocuments 只是把任务提交进队列，Meilisearch 异步建索引。
      // 不等它完成就返回，等于"提交成功 ≠ 能搜到"——上层会把状态标成 indexed，
      // 而这条内容其实还搜不出来。必须等到任务真正结束。
      // 注意：等待任务在 client.tasks 上（meilisearch@0.59 的 Index 上没有这个方法）
      await this.client.tasks.waitForTask(task.taskUid);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `[indexChunk] Failed to index chunk ${data.chunkId}: ${message}`,
      );
      // 必须抛：吞掉会让 chunk 记成 successCount++，文档被标 indexed，
      // 但 Meili 里没有这条内容——状态与实际不一致。
      throw error;
    }
  }

  /**
   * 从 Meilisearch 删除一个 chunk
   *
   * 什么时候调用:
   *   删除文档或重新切片时调用。
   *   旧的 chunk 需要从 Meilisearch 里删掉。
   */
  async deleteChunk(chunkId: string): Promise<void> {
    if (!this.client) return;

    try {
      const index = this.client.index(this.indexName);
      await index.deleteDocument(chunkId);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(
        `[deleteChunk] Failed to delete chunk ${chunkId}: ${message}`,
      );
    }
  }

  /**
   * 删除一篇文档在 Meilisearch 里的全部 chunk
   *
   * 为什么需要它（缺陷 B）:
   *   更新文档时 PG 会删掉旧 chunk、再建新 chunk（新 id）。
   *   如果 Meili 不同步删除，旧版本的条目会永久留着——BM25 层照样能命中旧内容，
   *   而向量层已经换成新版，两层结论互相矛盾。
   *   按 documentId 过滤一次删完，不依赖「PG 里还查不查得到旧 chunk id」。
   *
   * 与 deleteChunk 的区别:
   *   deleteChunk            → 已知 chunk id，删一条
   *   deleteChunksByDocument → 不知道 chunk id，按文档一次删完
   *
   * 注意: 这里失败必须抛。孤儿条目是这条路径存在的唯一理由，
   *       静默跳过等于回到修复前的状态。
   *
   * 返回值:
   *   true  = 删除任务已完成
   *   false = client 不可用，这一侧无法执行（调用方据此决定是否跳过/告警）
   *   Meili 报错仍然抛，交给调用方决定 best-effort 还是阻断。
   */
  async deleteChunksByDocument(documentId: string): Promise<boolean> {
    if (!this.client) {
      this.logger.error(
        `[deleteChunksByDocument] Meilisearch client unavailable; ` +
          `orphan chunks may remain for document ${documentId}`,
      );
      return false;
    }

    try {
      const index = this.client.index(this.indexName);
      const task = await index.deleteDocuments({
        filter: `documentId = "${documentId}"`,
      });
      // 删除是异步任务：提交成功 ≠ 已经删干净。不等任务完成就返回，
      // 紧接着的检索仍可能命中这批条目。
      await this.client.tasks.waitForTask(task.taskUid);
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `[deleteChunksByDocument] Failed to delete chunks of ${documentId}: ${message}`,
      );
      throw error;
    }
  }

  /**
   * 翻转一批 chunk 的「是否当前对外版本」标记
   *
   * 知识库切换版本时调用：目标版本 → true，其余 → false。
   * 用 updateDocuments 只更新 isActiveVersion 一个字段，正文不动。
   *
   * 为什么不用 filter 批量更新？
   *   Meilisearch 没有「按过滤条件批量更新字段」的 API，只能给 id 列表。
   */
  async setChunkActiveFlags(
    flags: Array<{ chunkId: string; isActiveVersion: boolean }>,
  ): Promise<void> {
    if (!this.client) {
      this.logger.error(
        '[setChunkActiveFlags] Meilisearch client unavailable; version flags not switched',
      );
      // 必须抛：标记没翻成功却继续写 PG，会造成「库说新版、搜索还是旧版」
      throw new Error('Meilisearch client unavailable');
    }
    if (flags.length === 0) return;

    try {
      const index = this.client.index(this.indexName);
      const task = await index.updateDocuments(
        flags.map((f) => ({
          id: f.chunkId,
          isActiveVersion: f.isActiveVersion,
        })),
      );
      await this.client.tasks.waitForTask(task.taskUid);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`[setChunkActiveFlags] Failed: ${message}`);
      // 必须抛：翻标记失败却继续写 PG，会造成「库说新版、搜索还是旧版」
      throw error;
    }
  }

  /**
   * 只更新一批 chunk 的元数据字段（字段合并，不重嵌入、不动正文）
   *
   * 用于关键词自动生效/回滚：改的是 Meili 里的 keywords 字段，
   * 让 BM25 立即看见新词，不需要重跑 embedding。
   *
   * 与 indexChunk 的区别:
   *   indexChunk         → 整条覆盖（正文 + 元数据）
   *   updateChunkMetadata → 只合并传入字段；未传字段保持原值
   */
  async updateChunkMetadata(
    chunkIds: string[],
    metadata: {
      keywords?: string[];
      domain?: string;
      title?: string;
    },
  ): Promise<void> {
    if (chunkIds.length === 0) return;

    if (!this.client) {
      this.logger.error(
        '[updateChunkMetadata] Meilisearch client unavailable; metadata not updated',
      );
      // 必须抛：调用方要把候选标 FAILED 并等补偿任务重试
      throw new Error('Meilisearch client unavailable');
    }

    try {
      const index = this.client.index(this.indexName);
      const task = await index.updateDocuments(
        chunkIds.map((chunkId) => ({ id: chunkId, ...metadata })),
      );
      await this.client.tasks.waitForTask(task.taskUid);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `[updateChunkMetadata] Failed for ${chunkIds.length} chunk(s): ${message}`,
      );
      throw error;
    }
  }

  /**
   * 删除一篇文档里低于指定版本的 chunk 索引
   *
   * 保留期结束后由 KbVersionService 调用。必须与 PG 侧的删除成对执行——
   * 只删一侧的话，回滚后那一侧就是空的。
   */
  async deleteChunkVersionsBelow(
    documentId: string,
    version: number,
  ): Promise<void> {
    if (!this.client) return;

    try {
      const index = this.client.index(this.indexName);
      const task = await index.deleteDocuments({
        filter: `documentId = "${documentId}" AND documentVersion < ${version}`,
      });
      await this.client.tasks.waitForTask(task.taskUid);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(
        `[deleteChunkVersionsBelow] Failed for ${documentId} < v${version}: ${message}`,
      );
    }
  }

  /**
   * 删除一篇文档里指定版本的 chunk 索引
   *
   * 用于 reindex：只重建当前版本，保留保留期内可回滚的旧版本。
   * 与 deleteChunksByDocument 的区别是删除范围精确到版本；
   * 与 deleteChunkVersionsBelow 的区别是不动更低版本。
   *
   * 失败必须抛：调用方随后会删除 PG 侧同版本 chunk 并用新 id 重建，
   * 如果 Meili 还留着旧 id 且标记为激活，搜索会继续返回已不存在于 PG 的内容。
   */
  async deleteChunkVersion(documentId: string, version: number): Promise<void> {
    if (!this.client) {
      this.logger.error(
        `[deleteChunkVersion] Meilisearch client unavailable; ` +
          `stale chunks may remain for ${documentId} v${version}`,
      );
      // 必须抛：调用方随后会用新 id 重建同版本 chunk，
      // 静默返回会让旧 id 且标记为激活的条目继续被 BM25 命中。
      throw new Error('Meilisearch client unavailable');
    }

    try {
      const index = this.client.index(this.indexName);
      const task = await index.deleteDocuments({
        filter: `documentId = "${documentId}" AND documentVersion = ${version}`,
      });
      await this.client.tasks.waitForTask(task.taskUid);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `[deleteChunkVersion] Failed for ${documentId} v${version}: ${message}`,
      );
      throw error;
    }
  }

  /**
   * 批量存入 chunks（一次性存多个）
   *
   * 什么时候用:
   *   初始化/重建时用。
   *   比如 Reindex All 按钮，需要把所有文档的 chunks 重新存一遍。
   *
   * 和 indexChunk 的区别:
   *   indexChunk     → 一次存 1 个 chunk（上传文档时用）
   *   bulkIndexChunks → 一次存 N 个 chunk（批量重建时用，更快）
   */
  async bulkIndexChunks(
    chunks: Array<{
      chunkId: string;
      chunkIndex: number;
      content: string;
      documentId: string;
      title: string;
      domain: string;
      docId: string;
      keywords: string[];
      priority: string;
      contentType: string;
      locale: string;
      isActive: boolean;
      documentVersion?: number;
      isActiveVersion?: boolean;
    }>,
  ): Promise<void> {
    if (!this.client || chunks.length === 0) return;

    try {
      const index = this.client.index(this.indexName);
      const documents = chunks.map((chunk) => ({
        id: chunk.chunkId,
        chunkId: chunk.chunkId,
        chunkIndex: chunk.chunkIndex,
        content: chunk.content,
        documentId: chunk.documentId,
        title: chunk.title,
        domain: chunk.domain,
        docId: chunk.docId,
        keywords: chunk.keywords,
        priority: chunk.priority,
        contentType: chunk.contentType,
        locale: chunk.locale,
        isActive: chunk.isActive,
        documentVersion: chunk.documentVersion ?? 1,
        isActiveVersion: chunk.isActiveVersion ?? true,
      }));

      const response = await index.addDocuments(documents);

      this.logger.log(
        `[bulkIndexChunks] Indexed ${chunks.length} chunks into Meilisearch (task: ${response.taskUid})`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`[bulkIndexChunks] Failed: ${message}`);
    }
  }

  /**
   * 检查 Meilisearch 是否可用
   *
   * 翻译成人话:
   *   看看菜单索引本能不能用。
   *   如果 Meilisearch 挂了，返回 false，上层会跳过 BM25 搜索。
   */
  get isAvailable(): boolean {
    return this.client !== null;
  }

  // ===========================================================================
  // 章节摘要索引（broad 文档模式）
  // ===========================================================================

  /**
   * 批量写入 section 摘要文档。
   *
   * 入库时一律 isActiveVersion=false：新版本要等 KbVersionService 过门后，
   * 由 setSectionActiveFlags 一起翻 true，与 chunk 索引同进同出。
   *
   * 失败必须抛：调用方（入库 job）据此重试，避免「chunk 索引有、section
   * 索引缺」的版本。重试是幂等的，addDocuments 按 sectionId upsert。
   */
  async indexSections(
    sections: Array<{
      sectionId: string;
      documentId: string;
      documentVersion: number;
      sectionIndex: number;
      headingPath: string;
      title: string;
      summary: string;
      keywords: string[];
      domain: string;
      docId: string;
      priority: string;
      contentType: string;
      locale: string;
      isActive: boolean;
      isActiveVersion?: boolean;
    }>,
  ): Promise<void> {
    if (!this.client) {
      this.logger.error(
        '[indexSections] Meilisearch client unavailable; section summaries not indexed',
      );
      throw new Error('Meilisearch client unavailable');
    }
    if (sections.length === 0) return;

    try {
      const index = this.client.index(this.sectionIndexName);
      const task = await index.addDocuments(
        sections.map((section) => ({
          id: section.sectionId,
          sectionId: section.sectionId,
          documentId: section.documentId,
          documentVersion: section.documentVersion,
          sectionIndex: section.sectionIndex,
          headingPath: section.headingPath,
          title: section.title,
          summary: section.summary,
          keywords: section.keywords,
          domain: section.domain,
          docId: section.docId,
          priority: section.priority,
          contentType: section.contentType,
          locale: section.locale,
          isActive: section.isActive,
          isActiveVersion: section.isActiveVersion ?? false,
        })),
      );
      await this.client.tasks.waitForTask(task.taskUid);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `[indexSections] Failed to index ${sections.length} section(s): ${message}`,
      );
      throw error;
    }
  }

  /**
   * 在 section 摘要里做 BM25 检索（broad 模式的召回层之一）。
   * 只返回当前对外版本；domain 可选。client 不可用或搜索失败返回空数组，
   * 由调用方降级到 summary 向量层。
   */
  async searchSections(
    query: string,
    domain?: string,
    topK: number = 20,
  ): Promise<
    Array<{
      sectionId: string;
      sectionIndex: number;
      headingPath: string;
      title: string;
      summary: string;
      documentId: string;
      documentVersion: number;
      domain: string;
      docId: string;
      keywords: string[];
      priority: string;
      contentType: string;
      score: number;
    }>
  > {
    if (!this.client) return [];

    try {
      const index = this.client.index(this.sectionIndexName);
      const filterParts: string[] = ['isActiveVersion = true'];
      if (domain) filterParts.push(`domain = "${domain}"`);

      const response = await index.search(query, {
        limit: topK,
        filter: filterParts,
        attributesToSearchOn: ['headingPath', 'title', 'summary', 'keywords'],
        matchingStrategy: 'last',
        showRankingScore: true,
      });

      const hits = response.hits || [];
      if (hits.length === 0) return [];

      this.logger.log(
        `[Meili sections] ${hits.length} sections match ` +
          `(top score: ${typeof hits[0]._rankingScore === 'number' ? hits[0]._rankingScore.toFixed(4) : 'N/A'})`,
      );

      return hits.map((hit: any) => ({
        sectionId: hit.sectionId || hit.id || '',
        sectionIndex:
          typeof hit.sectionIndex === 'number' ? hit.sectionIndex : 0,
        headingPath: hit.headingPath || '',
        title: hit.title || '',
        summary: hit.summary || '',
        documentId: hit.documentId || '',
        documentVersion:
          typeof hit.documentVersion === 'number' ? hit.documentVersion : 1,
        domain: hit.domain || '',
        docId: hit.docId || '',
        keywords: Array.isArray(hit.keywords) ? hit.keywords : [],
        priority: hit.priority || '',
        contentType: hit.contentType || '',
        score: typeof hit._rankingScore === 'number' ? hit._rankingScore : 0,
      }));
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`[Meili sections] Search failed: ${message}`);
      return [];
    }
  }

  /**
   * 翻转一批 section 的「是否当前对外版本」标记。
   * 与 setChunkActiveFlags 成对调用：两侧都翻成功才算切换完成。
   */
  async setSectionActiveFlags(
    flags: Array<{ sectionId: string; isActiveVersion: boolean }>,
  ): Promise<void> {
    if (!this.client) {
      this.logger.error(
        '[setSectionActiveFlags] Meilisearch client unavailable; version flags not switched',
      );
      throw new Error('Meilisearch client unavailable');
    }
    if (flags.length === 0) return;

    try {
      const index = this.client.index(this.sectionIndexName);
      const task = await index.updateDocuments(
        flags.map((flag) => ({
          id: flag.sectionId,
          isActiveVersion: flag.isActiveVersion,
        })),
      );
      await this.client.tasks.waitForTask(task.taskUid);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`[setSectionActiveFlags] Failed: ${message}`);
      throw error;
    }
  }

  /**
   * 删除一篇文档里低于指定版本的 section 索引。
   * 与 deleteChunkVersionsBelow 成对执行——只删一侧，回滚后那一层就是空的。
   */
  async deleteSectionVersionsBelow(
    documentId: string,
    version: number,
  ): Promise<void> {
    if (!this.client) return;

    try {
      const index = this.client.index(this.sectionIndexName);
      const task = await index.deleteDocuments({
        filter: `documentId = "${documentId}" AND documentVersion < ${version}`,
      });
      await this.client.tasks.waitForTask(task.taskUid);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(
        `[deleteSectionVersionsBelow] Failed for ${documentId} < v${version}: ${message}`,
      );
    }
  }

  // ===========================================================================
  // 索引对账（reconcile）
  // ===========================================================================
  //
  // 对账需要先知道「Meili 里现在有哪些 id」，才能和 PG 的 active 版本做 diff。
  // 这些方法失败必须抛：对账的全部意义就是发现漂移，静默跳过等于假装一致。

  /** 列出某文档某版本的 chunk 索引 id（只取 id，空 query 返回全部命中）。 */
  async listChunkIdsByVersion(
    documentId: string,
    version: number,
  ): Promise<string[]> {
    return this.listEntryIds(this.indexName, documentId, version);
  }

  /** 列出某文档某版本的 section 索引 id。 */
  async listSectionIdsByVersion(
    documentId: string,
    version: number,
  ): Promise<string[]> {
    return this.listEntryIds(this.sectionIndexName, documentId, version);
  }

  /** 列出某文档在两个索引中的全部 id（不分版本，用于清理软删文档）。 */
  async listChunkIdsByDocument(documentId: string): Promise<string[]> {
    return this.listEntryIds(this.indexName, documentId);
  }

  async listSectionIdsByDocument(documentId: string): Promise<string[]> {
    return this.listEntryIds(this.sectionIndexName, documentId);
  }

  /** 按 id 批量删除 chunk 索引条目（孤儿清理）。 */
  async deleteChunksByIds(chunkIds: string[]): Promise<void> {
    await this.deleteEntriesByIds(this.indexName, chunkIds);
  }

  /** 按 id 批量删除 section 索引条目（孤儿清理）。 */
  async deleteSectionsByIds(sectionIds: string[]): Promise<void> {
    await this.deleteEntriesByIds(this.sectionIndexName, sectionIds);
  }

  private async listEntryIds(
    indexName: string,
    documentId: string,
    version?: number,
  ): Promise<string[]> {
    if (!this.client) {
      // 对账任务依赖这个列表判断漂移；返回空数组会把孤儿误判为已清理。
      throw new Error('Meilisearch client unavailable');
    }

    const index = this.client.index(indexName);
    const filter = [`documentId = "${documentId}"`];
    if (version != null) filter.push(`documentVersion = ${version}`);

    const ids: string[] = [];
    const pageSize = 1000;
    try {
      // 单文档条目远小于上限；分段读取只是防御性写法。
      for (let offset = 0; offset < 10000; offset += pageSize) {
        const response = await index.search('', {
          filter,
          limit: pageSize,
          offset,
          attributesToRetrieve: ['id'],
        });
        const hits = response.hits || [];
        for (const hit of hits) {
          if (hit?.id) ids.push(String(hit.id));
        }
        if (hits.length < pageSize) break;
      }
      return ids;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `[listEntryIds] Failed for ${indexName} document ${documentId}: ${message}`,
      );
      throw error;
    }
  }

  private async deleteEntriesByIds(
    indexName: string,
    ids: string[],
  ): Promise<void> {
    if (!this.client) {
      throw new Error('Meilisearch client unavailable');
    }
    if (ids.length === 0) return;

    try {
      const index = this.client.index(indexName);
      const task = await index.deleteDocuments(ids);
      await this.client.tasks.waitForTask(task.taskUid);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `[deleteEntriesByIds] Failed for ${ids.length} ${indexName} entries: ${message}`,
      );
      throw error;
    }
  }
}
