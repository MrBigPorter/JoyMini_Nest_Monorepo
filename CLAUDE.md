# JoyMini Nest Monorepo

## Stack

- **Backend**: NestJS + Prisma (PostgreSQL) + Redis + LangGraph.js
- **Frontend**: Next.js (`apps/frontend-blog/`, `apps/admin-next/`)
- **Mobile**: Flutter at `/Users/porter/Developer/JoyMini_Flutter_App/` (separate project)
- **Shared**: `packages/ui/` (shadcn/ui), `packages/shared/` (types)
- **Docker**: Colima (lightweight VM, replaces OrbStack) — disk on MySSD

## Project Structure

```
apps/api/                    — NestJS backend (main workspace)
apps/api/src/
  admin/                     — Admin API modules
  client/
    ai-customer/             — AI customer service (LangGraph)
      graph/                 — LangGraph state / nodes / tools
      dto/                   — SSE request DTO
      knowledge/             — RAG retrieval + prompt resolver
    auth/                    — Auth (JWT/login)
  common/                    — Shared guards, decorators, Redis, Prisma
apps/frontend-blog/          — Next.js blog frontend
apps/admin-next/             — Next.js admin dashboard
nginx/conf.d/                — Nginx configs (SSE proxy_buffering off)
docs/AI-joymini/             — Feature specs & architecture docs
```

## Key Architecture

- **LangGraph**: StateGraph with orchestrator node, 9 intent routing via pgvector
- **Orchestrator node**: Score Gap Check（阈值见 `graph/config/intent-thresholds.ts`），close-contenders truncation
- **RAG**: 4-tier retrieval + Meilisearch + Infinity embedding (bge-m3) + Jina reranker
- **Embedding / Reranker**: Embedding 由 API 远程 HTTP 调用线上的 InfinityProvider（bge-m3，1024 维），本地开发不需要也不应该运行本地 embedding 模型/容器；本地配置 `INFINITY_EMBEDDING_BASE_URL=https://api.joyminis.com/infinity` + `INFINITY_EMBEDDING_MODEL=BAAI/bge-m3`（生产容器内直连 `http://joymini-infinity:7997`）。JinaProvider 只做 rerank（`jina-reranker-v3`，配置 `JINA_API_KEY`），不提供 embedding。embedding 不做跨 provider 回退；未配置 `INFINITY_EMBEDDING_BASE_URL` 时 `generateEmbedding()` 返回 null（检索退化到 BM25/RRF），评测指标不可与 bge-m3 基线比较
- **Chat LLM**: DeepSeek API (cloud), no local LLM needed
- **SSE**: 5-layer Redis rate limiting + circuit breaker + streamEvents bridge
- **Auth**: JWT guards (JwtAuthGuard, OptionalJwtGuard)
- **Checkpointer**: PostgresSaver 默认（`AI_CHECKPOINTER=postgres`，跨重启/多实例共享 thread 状态）；`AI_CHECKPOINTER=memory` 或 Postgres 初始化失败时降级到 MemorySaver（显式 WARN/ERROR + `memory-degraded` 状态，不静默降级）

## Commands

```bash
# Start/stop Colima
colima start --memory 4 --cpu 4     # 首次
colima start                         # 重启电脑后
colima stop                          # 用完关掉（0 内存占用）

# Start by phase (按内存从小到大)
make up-db          # DB + redis (~500MB)    跑迁移、本地后端
make up-backend     # + backend (~1.5GB)      开发 API
make up-ai          # + AI 服务 (~4GB)        测试 AI 对话

# Start/stop services
make start-db / start-redis / start-backend
make stop-db / stop-redis / stop-backend
make start-frontend / stop-frontend   # admin + blog + nginx
make stop-ai      # 停 AI 服务（省内存）
make stop-extra   # 停全部非核心

# Memory
make mem      # 查看容器内存占用

# Prisma
make migrate-local     # 本地跑迁移（先 make up-db）
make prisma-studio-local  # 本地 Prisma Studio

# Local dev
make dev-api          # 本地启动后端（不吃 Docker 内存）
yarn workspace @lucky/admin-next dev   # admin 前端

# Type-check
yarn workspace @lucky/api tsc --noEmit --pretty
```

## NestJS Patterns

- Controller: only I/O, validate with DTO, call service
- Service: business logic, throw BizException
- Guards: JwtAuthGuard + RolesGuard for auth
- DTO: `class-validator` decorators for validation
- Modules: register providers, exports, imports
- Decorators: `@CurrentUserId()`, `@RealIP()`, `@CurrentDevice()`

## Docs

- `docs/current-task.md` — current task context
- `docs/coding-standards.md` — 9-dimension code quality checklist
- `openspec/specs/` — 系统行为契约（唯一真源）；`openspec/changes/` — 进行中变更，`tasks.md` 是唯一任务清单
- `docs/AI-joymini/` — all feature specs (numbered, ordered)

## Rules (mandatory before coding)

0. 新需求先走 `/req-gate`（分级 → 边界四问 → WHAT 简报 → openspec-propose）；OpenSpec 是契约源，不要新建 `docs/superpowers/specs/` 或 `docs/superpowers/plans/`
1. Read `docs/current-task.md` — confirm what to work on
2. Read `docs/coding-standards.md` — check 9 dimensions (boundary, test, UX, perf, maintainability, security, observability, resilience, modularity)
3. Check `docs/AI-joymini/` for relevant specs — don't implement without a spec
4. Read 2 existing files in the same area to match style and patterns
5. Run type check before marking done (`yarn workspace @lucky/api tsc --noEmit --pretty` for Nest, `dart analyze` for Flutter)

## 排查与运行环境规矩

- **入口固定**：admin 验收固定 `http://admin-dev.joyminis.com`（nginx → backend:3000 / admin 4001）。排障时不得把「直连 4001 / 改端口 / 改 `NEXT_PUBLIC_API_BASE_URL` / 动 nginx」当第一反应或建议动作；只有日志证明链路断了才提，且先给文件清单等点头。
- **先证据后结论**：前端报错先定位文案来源（`file:line`），再查 nginx access log + 后端日志找对应请求；找不到请求就写「未找到证据」，不输出推测性根因，更不据此建议改环境。
- **不改既定用法**：长期稳定使用的命令、端口、域名、启动方式视为正确；要用户换用法必须给证据、影响范围、是否可逆，并等一句明确同意。
- **提问只问无法自证的那一个**：一次一个问题，同时说明正在看哪些日志，不把「你去复现一下」当主要手段。
