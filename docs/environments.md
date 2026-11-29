# 环境契约（Environment Contract）

> 适用范围：本 monorepo 的 **local dev / QA / production** 三套环境。
> 环境名固定为 `local-dev` / `qa` / `production`；`NODE_ENV` 的 `development` / `test` / `production` **不是**环境名。
> 最后核验：2026-11-28，HEAD `722d0862`（核验时工作区有未提交修改）。核验记录见 [附录 G](#g-核验记录)。
>
> **优先级**：环境拓扑、端口、数据归属以本文为准；系统行为要求以 `openspec/specs/` 为准。
> 两者冲突时，行为以 spec 为准、拓扑以本文为准，并且必须提 PR 修正另一方。
> 旧文档与本文冲突的，以本文为准；冲突清单见 [附录 F](#f-旧文档冲突索引)。

---

## 0. 一句话契约

**你在哪个页面看不决定数据在哪；请求最终到达哪个 API，就写进那个 API 所连的数据库。**

---

## 1. 30 秒判断：我现在看的是哪套？

### 1.1 地址 → 环境

| 你看到的地址 | 前端在哪 | 数据大概率来自 | 注意 |
|---|---|---|---|
| `http://localhost:4001` | 本机 Next 进程 | 本地 API `:3000`；**SSR 可能读生产** | 见 1.3，不要凭地址栏下结论 |
| `http://127.0.0.1:4101` | 本机 QA admin | QA API `:4102` → QA 库 `:5433` | QA 栈未启动时打不开 |
| `https://admin.joyminis.com` | Cloudflare Workers | 生产 API | 生产 |
| `https://admin-dev.joyminis.com` | 通常由本机 `/etc/hosts` + dev nginx 提供 | 本地 API | **不是生产**；wrangler 里没有这个路由，workflow 的 `preview` 文案不等于它 |
| `https://api.joyminis.com` | 生产 nginx | 生产库 | 生产 |
| `https://tarsierlabs.app` | 生产 VPS 上的 blog | 生产 API | 生产 |

### 1.2 三条自证命令

```bash
# 1) API 身份：看 commitSha。目前没有环境名字段（已知缺陷 V3）。
curl -s http://localhost:3000/api/v1/health
curl -s http://127.0.0.1:4102/api/v1/health
curl -s https://api.joyminis.com/api/v1/health

# 2) 本地 / QA 数据库身份（库名 + 容器内端口）
docker exec lucky-db sh -c \
  'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "select current_database(), current_setting('"'"'port'"'"');"'
docker exec lucky-db-qa sh -c \
  'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "select current_database(), current_setting('"'"'port'"'"');"'

# 3) 端口映射：确认你连的宿主端口属于哪个容器
docker port lucky-db
docker port lucky-db-qa
docker port lucky-redis
docker port lucky-redis-qa
```

2026-11-28 实测输出（注意字段在统一信封的 `data` 下；响应形状可能随进程版本变化，以当场输出为准）：

```text
$ curl -s http://localhost:3000/api/v1/health
{"code":10000,"message":"success","tid":"…","data":{"ok":true,"commitSha":"unknown"}}

$ curl -s https://api.joyminis.com/api/v1/health
{"code":10000,"message":"success","tid":"…","data":{"ok":true,"commitSha":"b8e4c1dc…"}}

$ docker exec lucky-db ... select current_database(), current_setting('port');
joy_mini|5432
```

- 本地 host 进程没有注入 `APP_VERSION` / `GIT_SHA`，所以 `commitSha` 是 `unknown`。看到具体 sha，说明该进程注入了版本号。
- QA API `4102` 在 2026-11-28 未启动；`curl` 失败就是“QA 没开”，不是“环境坏了”。
- 生产库没有公网端口，只能在 VPS 上执行同样的 `docker exec lucky-db-prod ...`。**不要从笔记本直连生产 5432。**

### 1.3 为什么本地页面会显示生产数据

2026-11-28 观察到的真实案例：

- 本地 `localhost:4001` 的反馈页显示 **46 条**，时间 `11/28 01:27–01:33`；
- 本地库 `joy_mini` 里是 **306 条**，最新 `11-26`。

原因不是数据库串了，而是 **admin-next 的服务端渲染基址可以指向生产**：

- 浏览器端 axios：`NEXT_PUBLIC_API_BASE_URL || '/api'`
- SSR axios：`INTERNAL_API_URL || API_BASE_URL || 'http://localhost:3000/api'`
- Server Component 的 `serverFetch`：`INTERNAL_API_URL || NEXT_PUBLIC_API_BASE_URL || 'http://localhost:3000'`

三条路径的默认值和优先级都不一样。Next dev 会自动加载 `apps/admin-next/.env.development`（已入库）；**如果其中设置了 `INTERNAL_API_URL=https://api.joyminis.com/api`，本地 SSR 就会读生产，而浏览器里的 `/api` 仍走本地 nginx。**
页面地址是本地，数据却是生产——这就是你看到的 46 条。

**当场确认方法**：打开 DevTools → Network，看文档请求和 XHR 的 host。
看到 `localhost:3000` 或 `127.0.0.1` 才是本地；看到 `api.joyminis.com` 就是生产，无论地址栏写的是什么。

---

## 2. 三套环境

### 2.1 总表

| 维度 | Local dev | QA（本地隔离栈） | Production |
|---|---|---|---|
| 定位 | 你的开发机 | 你的开发机，第二套隔离栈 | VPS + Cloudflare |
| 前端 | `localhost:4001`（host Next） | `127.0.0.1:4101`（host） | `admin.joyminis.com`（Workers）；blog `tarsierlabs.app` |
| API | `localhost:3000/api` | `127.0.0.1:4102/api` | `api.joyminis.com/api` |
| 数据库 | `lucky-db` `:5432`，库 `joy_mini` | 声明 `lucky-db-qa` `:5433`，库 `joy_mini_qa`；当前实例是匿名卷（V9） | `lucky-db-prod`（无公网端口） |
| Redis | `lucky-redis` `:6379` | 声明 `lucky-redis-qa` `:6382`（独立实例）；当前未启动 | `lucky-redis-prod`（无公网端口） |
| 搜索 | `joymini-meilisearch` `:7700` | ❓ 由 `qa/.env.qa` 决定；QA compose 未自带 Meilisearch | `joymini-meilisearch`（VPS 内） |
| env 文件 | `apps/api/.env`（host）或 `deploy/.env.dev`（容器） | `qa/.env.qa` | `deploy/.env.prod`（仅在 VPS） |
| 启动方式 | `make up-db` + `make dev-api`；admin 另起 | 声明 `qa/compose.qa.yml` + `qa/scripts/restart-api.sh`；当前实例非 compose 管理（V9） | CI 部署 + VPS compose |
| 数据寿命 | Colima 卷；`colima stop` 保留，`make wipe` 删除 | 声明卷 `down -v` 删除；当前匿名卷不受管（V9） | 生产卷 + 每日备份 |
| 谁写入 | 你 | 你 / QA harness | 真实用户、迁移、显式指向生产的评测 |
| 评测默认目标 | `http://localhost:3000/api` | `127.0.0.1:4102/api` | 必须显式指定，不能靠默认 |

### 2.2 Local dev

- **admin 是宿主进程，不是 compose 服务**。`make start-admin` 后台起、`make dev-admin` 前台起，端口 `4001`（`apps/admin-next/package.json:6`）。compose 里的 admin 段已注释（`compose.yml:114-165`）。
- **API 有两种互斥模式，都占 3000**：
  - 宿主：`make dev-api` → `yarn workspace @lucky/api start:dev`，读 `apps/api/.env`（`Makefile:213-215`）；
  - 容器：`lucky-backend-dev`，读 `deploy/.env.dev`（`compose.yml:24-58`）。
  - 同一时间只能有一个绑定 3000；两个都起会端口冲突。
  - `apps/api/.env` 与 `deploy/.env.dev` **会漂移**，不要假设它们一致。
- **DB / Redis / Meili**：`lucky-db` 5432（compose key `db_data`）、`lucky-redis` 6379（`redis_data`，AOF）、`joymini-meilisearch` 7700（`meili_data`）。Docker 真名带项目前缀，见附录 C。定义见 `compose.yml:291-333,418-434`。
- **数据寿命**：卷在 Colima VM 磁盘上。`colima stop` 不丢数据；`make wipe` / `docker compose down -v` / `colima delete` 会丢。
- **dev nginx 可选**：`lucky-nginx-dev` 监听 80/443，把 `admin-dev.joyminis.com` 等别名转到 `host.docker.internal:4001`，`/api` 转给后端（`nginx/nginx.dev.conf:20-24,338,369`）。
- **dev 域名不是本地专属**：`cloudflared.yml` 可选把同一批 dev 域名通过隧道发布到公网。隧道开着时，别人能访问你的 dev；数据仍是本地的。

### 2.3 QA（本地隔离栈，不是 staging）

- **声明的启动方式**：`docker compose -f qa/compose.qa.yml up -d`。`db-qa` 绑 `127.0.0.1:5433`，库 `joy_mini_qa`；`redis-qa` 绑 `127.0.0.1:6382`；命名卷 `lucky-db-qa-data`（`qa/compose.qa.yml:6-38`）。
- **当前运行态与声明不一致（V9）**：2026-11-28 的 `lucky-db-qa` 没有 compose labels、挂的是匿名卷；`lucky-redis-qa` 未运行。也就是说，**当前 QA 容器不是由这个 compose 文件管的**。先检查再操作：
  ```bash
  docker inspect -f '{{json .Config.Labels}}' lucky-db-qa   # {} = 不是 compose 起的
  docker inspect -f '{{range .Mounts}}{{.Type}}:{{.Name}} {{end}}' lucky-db-qa
  ```
  在这种状态下，`docker compose -f qa/compose.qa.yml down -v` **不会**清掉现有容器和匿名卷。要恢复成声明状态，需先停掉手工容器，再 `up -d`；这是修复动作，不在本文范围内。
- 启动 API：`qa/scripts/restart-api.sh` 在 `4102` 起一个宿主 Nest，环境来自 `qa/.env.qa`（脚本第 21-26 行）。
- admin 在 `4101`，用 `NEXT_PUBLIC_API_BASE_URL=http://127.0.0.1:4102/api` 指向 QA API（`qa/reports/batch-1.md:24-25,40`）。
- **隔离是硬约束**：QA compose 明确“Never shares volumes/ports with the dev stack”（`qa/compose.qa.yml:1`）。
- **没有远程 QA/staging**。`qa/` 是本地第二套栈；GitHub 的 `preview` environment 只是密钥容器，不是另一台 QA 主机。
- 旧文档 `docs/AI-joymini/120-开发与集成测试分工及验收流程.md:219-237` 写的 API `4000`、Redis DB `15` 已过时；实际是 `4102` 与独立实例 `6382`。
- **QA 不会被 `make up-*` 自动启动**。`4102` 不监听 = QA 没开，不是坏了。

### 2.4 Production

- **admin**：Cloudflare Workers 项目 `lucky-admin-next-prod`，路由固定 `admin.joyminis.com/*`（`wrangler.jsonc:3,11-16`）。`deploy-admin-cloudflare.yml` 在 `main` 和 `test` 上都执行同一个 `opennextjs-cloudflare deploy -c wrangler.jsonc`（`:228`），所以 **`test` 构建会覆盖生产 admin**；workflow 里的 `preview` 标签和 `admin-dev` 通知文案不改变实际目标。
- **API**：`api.joyminis.com` → `lucky-nginx-prod`（80/443）→ `backend:3000`（仅内网 `expose`）；容器名 `lucky-backend-prod`（`compose.prod.yml:31-32,84-98`）。
- **blog**：`tarsierlabs.app` / `tarsier.joyminis.com` → `lucky-frontend-blog-prod:3000`（`compose.prod.yml:231-232`）。
- **数据**：`lucky-db-prod`（pgvector/pg16）、`lucky-redis-prod`、`joymini-meilisearch`（`compose.prod.yml:119-120,157-158,184-185`）。DB / Redis / Meili 都**没有公网端口**。
- **部署目录**：`/opt/lucky`；编排 `compose.prod.yml`；环境 `deploy/.env.prod`（只在 VPS，不在仓库）；镜像 tag `:latest`。
- **迁移**：部署时执行 `prisma migrate deploy`（`deploy-backend.yml:538`）。
- **备份 / 恢复**：`deploy/backup.sh`（每日 03:00，由 VPS 定时任务触发）、`deploy/rollback.sh`。
- **写入者**：真实用户、部署迁移、以及**显式指向生产**的评测。生产库含 PII，按敏感数据处理。

---

## 3. 请求落地与数据归属

### 3.1 admin-next 的三条基址路径

| 调用点 | 解析顺序 | 未配置时默认 | 风险 |
|---|---|---|---|
| 浏览器 axios（`src/api/http.ts:67-74`） | `NEXT_PUBLIC_API_BASE_URL \|\| '/api'` | `/api` | 构建时内联；改了要重新构建 |
| SSR axios（同文件） | `INTERNAL_API_URL \|\| API_BASE_URL \|\| 'http://localhost:3000/api'` | 本地 | 可被 env 指到生产 |
| Server Component `serverFetch`（`src/lib/serverFetch.ts:13-19`） | `INTERNAL_API_URL \|\| NEXT_PUBLIC_API_BASE_URL \|\| 'http://localhost:3000'` | 本地（**无 `/api` 后缀**） | 与 axios 默认不一致 |

> `apps/admin-next/.env.development` 与 `.env.production` **都已入库**。它们只能放公开变量（`NEXT_PUBLIC_*`），不得放任何密钥。
> `.env.development` 会被 Next dev 自动加载；如果它有 `INTERNAL_API_URL` / `API_BASE_URL`，本地 SSR 就会用这些值。判断数据来源时不要跳过它。

### 3.2 落地图

```text
本地浏览器
  localhost:4001 (Next 浏览器代码)
    └─ NEXT_PUBLIC_API_BASE_URL || '/api'
         └─ dev nginx :80/:443 ──► lucky-backend-dev:3000 ──► lucky-db
                                    （或 host :3000 make dev-api）──► lucky-db

本地 SSR（Server Component / 服务端 axios）
  Next server ──► INTERNAL_API_URL || API_BASE_URL || localhost:3000/api
                    └─ 指向哪，就读哪；可以是生产 ⚠️

QA
  127.0.0.1:4101 ──► 127.0.0.1:4102/api ──► lucky-db-qa

Production
  admin.joyminis.com (Cloudflare) ──► https://api.joyminis.com/api
    └─ lucky-nginx-prod ──► backend:3000 ──► lucky-db-prod

  tarsierlabs.app ──► lucky-frontend-blog-prod ──► backend:3000 ──► lucky-db-prod
```

### 3.3 数据归属规则

1. **一条请求只写它最终到达的 API 所连的数据库**。没有“页面在本地所以写本地”这回事。
2. **前端地址不是数据来源**。浏览器地址、SSR 基址、API 实际 host 可以三者不一致。
3. **要判断数据来源，看 API 请求的 host，或者直接查目标库**，不要看页面标题或地址栏。
4. **要写某套环境，就显式把 API 基址指向那套 API**，不要依赖默认值。

---

## 4. 部署矩阵：分支名不是环境选择器

| Workflow | 触发 | 分支 | 实际目标 | 证据 |
|---|---|---|---|---|
| `deploy-backend.yml` | push `main`/`test`；`workflow_dispatch`（**任意 ref**） | main / test / 任意 | 生产 `/opt/lucky`，跑生产迁移 | `:6-33` 触发；`:299` `environment: production`；`:431` `cd /opt/lucky`；`:538` `migrate deploy` |
| `deploy-blog-cloudflare.yml` | push `main`/`test` | main / test | VPS `/opt/lucky`，URL `tarsierlabs.app` | `:181` test 标 `preview`；`:238` 同一目录；`:330` 硬编码生产 URL |
| `deploy-admin-cloudflare.yml` | push `main`/`test` | main / test | 同一个 Worker `lucky-admin-next-prod`，路由 `admin.joyminis.com/*` | `wrangler.jsonc:3,11-16`；`:228` 同一 deploy 命令 |
| `deploy-admin-blog-cloudflare.yml` | push `main`/`test` | main / test | Cloudflare 上的 admin-blog | ❓ 目标未逐行核实 |
| `deploy-frontend-blog.yml`、`deploy-*-ecs.yml`、`deploy-infra.yml` | 已停用 | — | 无（历史 AWS/ECS 管线） | 文件头注释 |
| `eval-regression.yml` | `workflow_dispatch` | 任意 | 输入里任意 `base_url` | `:30` 自由输入；`:106` `E2E_ALLOW_REMOTE=1` |

**关键结论：**

- `deploy-backend.yml` 的 `test` 与 `main` 都进 `environment: production`，目标主机、路径、数据库迁移完全相同。**push 到 `test` 就是发生产。**
- `deploy-blog-cloudflare.yml` 在 `test` 上标 `preview`，但目录、compose、URL 都是生产；`preview` 只是 GitHub environment 标签，不是另一套主机。在 preview secret 未核实前，**按生产对待**。
- `deploy-admin-cloudflare.yml` 的 `test` **不是**另一个域名：wrangler 固定 `lucky-admin-next-prod` + `admin.joyminis.com/*`，test 构建会覆盖生产 admin。只有 `NEXT_PUBLIC_APP_ENV` 和通知文案变成 `preview`；API base 来自 preview environment secret，仓库内不可见。
- 2026-11-28 生产 `/api/v1/health` 返回 `commitSha=b8e4c1dc…`；该提交只存在于 `feat/kb-regression-gate-eval-token`，不在 `main`。说明**生产可以由非 `main` 的 ref 通过 `workflow_dispatch` 部署**（这次是你批准的演练，但机制本身没有分支守卫）。

---

## 5. 契约条款 C1–C10

状态图例：✅ 成立　⚠️ 部分成立　❌ 违反　❓ 无法验证

| 编号 | 条款 | 状态 | 后果 / 核验 |
|---|---|---|---|
| **C1** | 一条请求只写它落地的那套环境；禁止跨环境写同一份数据。 | ⚠️ | 机制上成立；误判来自前端基址，不来自数据库共享。核验：查目标库。 |
| **C2** | 每个前端启动方式必须显式声明 API 基址；不得依赖隐式 fallback 指向未知环境。 | ❌ | 本地 SSR 可指生产。核验：Network / `INTERNAL_API_URL`。 |
| **C3** | 每个环境的 API 必须自证身份（`environment` + `commitSha`）；管理端必须显示当前 API host 与环境。 | ❌ | 只有 `commitSha`，无环境名、无徽标。核验：`/api/v1/health`。 |
| **C4** | 每次评测 run 必须记录 `environment` + `apiBaseUrl` + `commitSha`；发布证据只认目标环境跑出的 run。 | ❌ | DB 记录不存 `apiBaseUrl`。核验：run 详情 / DB。 |
| **C5** | 生产部署只能由 `main` 或显式批准的目标触发；`test`/任意 ref 不得直接发生产。 | ❌ | push test 或 dispatch 任意分支都会发生产。核验：部署矩阵。 |
| **C6** | 本地与 CI 默认拒绝非 localhost；远程目标必须显式声明。 | ⚠️ | harness 有 localhost 守卫，但 CI 无条件 `E2E_ALLOW_REMOTE=1`。核验：`config.mjs:95-100`、`eval-regression.yml:106`。 |
| **C7** | 三套环境的端口、卷、env 文件固定且不共享；以本文附录为准。 | ⚠️ | QA 端口在旧文档中漂移。核验：`compose.yml`、`qa/compose.qa.yml`。 |
| **C8** | 环境拓扑以本文为准，系统行为以 `openspec/specs/` 为准；冲突必须提 PR 修正。 | ⚠️ | 本文生效后成立；旧文档仍有冲突。核验：附录 F。 |
| **C9** | 备份/恢复按环境隔离；生产备份不得未脱敏还原到 dev/QA。 | ❓ | 脚本存在，未见环境守卫。核验：`deploy/backup.sh`、`rollback.sh`。 |
| **C10** | 改端口、卷、env 文件名、域名必须同 PR 修改本文并跑核验命令。 | ❌ | 目前无机制。核验：PR 模板/评审。 |

---

## 6. 现状违规 V1–V9

### V1 生产部署没有分支守卫

- `deploy-backend.yml:6-33`：`push: [main, test]` + `workflow_dispatch`（任意 ref），无 `if` 守卫；`:299` 固定 `environment: production`；`:431` 进 `/opt/lucky`；`:538` 跑生产迁移。
- `deploy-blog-cloudflare.yml:181` 在 test 上标 `preview`，但 `:238` 同一 `/opt/lucky`、`:330` 生产 URL。
- `deploy-admin-cloudflare.yml` 在 test 上仍部署 `wrangler.jsonc` 里固定的 `lucky-admin-next-prod` + `admin.joyminis.com/*`（`:228`），会覆盖生产 admin。
- 2026-11-28 生产 `commitSha` 是 `b8e4c1dc…`，`git branch --contains` 只命中 `feat/kb-regression-gate-eval-token`。

**后果**：一次误 push 或误 dispatch 就能把任意分支的代码和迁移送进生产。

### V2 本地 admin 的 SSR 可读生产

- `src/api/http.ts:67-74`、`src/lib/serverFetch.ts:13-19` 的 fallback 可被 `INTERNAL_API_URL` 指到生产。
- `apps/admin-next/.env.development` 已入库并参与解析。
- 2026-11-28 本地页面 46 条（11/28 01:27–01:33）vs 本地库 306 条（最新 11-26）。

**后果**：你在本地做的判断，可能基于生产数据；反过来，本地写入也可能落到生产。

### V3 没有环境自证

- 实际 health 路由是 `apps/api/src/app.controller.ts:8-16`，只返回 `{ok, commitSha}`；`health.controller.ts:12-27` 的 `envStatus` 被重复路由遮蔽。
- `NEXT_PUBLIC_APP_ENV` 在 `Dockerfile.prod:53` / compose / Cloudflare workflow 注入，但 `apps/admin-next/src` 中**无任何读取**。
- `apps/admin-next/src/lib/build-info.ts` 构造了环境视图模型，但只被它自己的单测引用；Header 没有环境/版本展示。
- `apps/admin-next/src/app/layout.tsx:6` 的 `metadataBase` 硬编码 `https://admin.joyminis.com`，本地页面的 `og:url` 也指生产，进一步误导“页面属于哪套环境”。
- 没有环境徽标、横幅或 host 显示。

**后果**：你无法从页面本身判断数据来源；只能靠 Network 或查库。

### V4 评测目标不落库，CI 可指生产

- 本地报告记录 `apiBaseUrl`（`tools/eval/e2e/run.mjs:1138`），但服务端 external run 记录**不存** `apiBaseUrl` / `environment`。
- `eval-regression.yml:30` 的 `base_url` 是自由文本，描述写“QA API 基址”，但没有任何校验；`:106` 固定 `E2E_ALLOW_REMOTE=1`，`:107-108` 直接使用输入。
- `tools/eval/e2e/config.mjs:69-72,95-100` 的 localhost 守卫只在本地生效，CI 把它关掉了。

**后果**：控制台/DB 无法回答“这次 run 打的是哪套环境”；标着 QA 的 run 可能打的是生产。

### V5 发版清单引用不存在的变量

- `docs/release-checklist.md:70-83` 使用 `QA_API_BASE_URL` / `PROD_API_BASE_URL`，仓库内没有定义。
- `:73` 的 curl 是 `${API_BASE_URL}/v1/health`，与正文的 `/api/v1/health` 不一致。
- `:88` 的 `node tools/eval/e2e/run.mjs` 未指定 `E2E_API_BASE_URL`，按默认会打 localhost，而不是 QA/生产。

**后果**：照抄清单会得到错误的目标或直接失败。

### V6 旧文档与事实冲突

| 文档 | 冲突 | 事实 |
|---|---|---|
| `docs/RUNBOOK.md:159` | nginx 仅 80 | dev nginx 发布 80 与 443 |
| `docs/RUNBOOK.md:162` | blog 3002 | blog 4002 |
| `docs/read/getting-started/ONBOARDING_CN.md:79-105` | 生产用 `output:'export'`；middleware 仅开发 | `next.config.ts` 用 `standalone`；middleware 开发和生产都跑 |
| `docs/blog/articles/admin-next/build-info-utilities.md:20-24` | 宣称页面展示 `local-dev`/`staging`/`production` | 没有这个 UI |
| `docs/AI-joymini/120-…md:219-237` | QA API 4000、Redis DB 15 | 实际 4102、独立实例 6382 |
| `docs/AI-joymini/92-AI核心链路-总纲.md:186` | “生产库待核” | 生产库未以此方式核验过 |

### V7 env 模板不完整

- `apps/admin-next` 没有 `.env.example`；`.env.development` 与 `.env.production` 都已入库。入库文件只能放 `NEXT_PUBLIC_*` 公共变量，**不得放任何密钥**；新增变量前先审查。
- `deploy/.env.example` 缺代码实际读取的 `DEEPSEEK_API_KEY`、`OTP_FIXED_CODE`、`OTP_PROVIDER`、`OTP_FIXED_MODE`、`OTP_ALLOW_FIXED_IN_PROD`、`NEXT_PUBLIC_API_BASE_URL`、`INTERNAL_API_URL`、`API_BASE_URL`。

**后果**：新环境无法只靠模板启动；变量名靠口口相传。

### V8 部署后只验存活，不验版本

- `deploy-backend.yml:556,623`、`deploy/monitor.sh`、`deploy/deploy.sh`、`deploy/rollback.sh` 检查 `/api/v1/health` 是否 200，但不比对 `commitSha` 与待发布提交。
- 唯一的人工检查在 `docs/release-checklist.md:70-73`。

**后果**：部署成功但跑的是旧镜像时，流水线不会发现。

### V9 QA 运行态不受 compose 管理

- `qa/compose.qa.yml:15-16,35-36` 声明命名卷 `lucky-db-qa-data`。
- 2026-11-28 实测：`lucky-db-qa` 的 `.Config.Labels` 为 `{}`，挂载是匿名卷（哈希名）；`lucky-redis-qa` 未运行。
- 后果：`docker compose -f qa/compose.qa.yml down -v` 管不到当前数据；重建或清理时会出现“以为清了 QA，其实清的是另一个卷”。先按 §2.3 的 `docker inspect` 确认，再操作。

---

## 7. 最小修复建议 P0–P4（本次未实施）

> 以下是建议，不是现状。任何改动都需要单独批准；生产部署相关改动不得顺手做。

### P0 — 先给生产部署加守卫

- 从 `deploy-backend.yml`、`deploy-blog-cloudflare.yml`、`deploy-admin-cloudflare.yml` 的 `push.branches` 移除 `test`，或给 deploy job 加 `if: github.ref == 'refs/heads/main'`。
- 保留 `workflow_dispatch`，但增加必填 `target_env` 输入，且仅允许 `production` 时走生产环境；非 main ref 需要显式确认。
- 验证：push `test` 不触发生产部署；从 feature 分支 dispatch 被拒绝或进入审批。
- 风险：会改变现有演练流程，需要和 `kb-regression-gate` 的演练方式一起调整。

### P1 — 让环境能自证

- 在**实际生效的** `app.controller.ts:8-16` 增加 `environment` 字段（来自显式 `APP_ENV` / `DEPLOY_ENV`，缺省 `unknown`），并合并/移除重复的 `health.controller.ts` 路由，避免再次被遮蔽。
- 管理端 Header 增加徽标：`NEXT_PUBLIC_APP_ENV` + 当前 API host；`production` 用红色，`preview` 用黄色，`local` 用绿色。
- 验证：三套环境 health 返回不同 `environment`；页面徽标与 Network 的 API host 一致。

### P2 — 评测记录目标环境

- external run 入库增加 `apiBaseUrl` 与 `environment`；控制台详情展示。
- CI 增加 `base_url` → 环境白名单校验；要求显式 `E2E_TARGET_ENV`，生产目标需单独批准。
- 验证：DB 里每次 run 都能读出目标；把 `base_url` 填成生产会被拒绝，除非显式声明。

### P3 — 修发版清单

- 定义 `QA_API_BASE_URL` / `PROD_API_BASE_URL`，或改成显式 URL；统一 `/api/v1/health` 路径；给 `run.mjs` 补 `E2E_API_BASE_URL`。
- 验证：清单命令可照抄执行。

### P4 — 旧文档加废弃横幅

- 对 V6 列的文档加“环境部分已废弃，以 `docs/environments.md` 为准”，再逐步重写。
- 验证：冲突文档顶部可见横幅。

---

## 8. 附录

### A. 端口表

| 端口 | 环境 | 服务 | 绑定 |
|---|---|---|---|
| 4001 | local | admin-next（host） | `0.0.0.0`（Next 参数） |
| 4101 | QA | admin（host） | 本机 |
| 3000 | local | API（host 或 `lucky-backend-dev`） | `127.0.0.1`（容器模式） |
| 4102 | QA | API（host） | `127.0.0.1` |
| 4002 | local | blog（host/container） | 容器内 `expose`；host 模式 4002 |
| 5432 | local | `lucky-db` | `0.0.0.0:5432` |
| 5433 | QA | `lucky-db-qa` | `127.0.0.1:5433` |
| 6379 | local | `lucky-redis` | `0.0.0.0:6379` |
| 6382 | QA | `lucky-redis-qa` | `127.0.0.1:6382` |
| 7700 | local / prod | Meilisearch | 本机 / VPS 内 |
| 80, 443 | local | `lucky-nginx-dev` | `0.0.0.0` |
| 80, 443 | prod | `lucky-nginx-prod` | 公网 |
| 3000 | prod | `lucky-backend-prod` | 仅 compose 内网 `expose` |
| 7997 | prod | `joymini-infinity`（可选，当前未启用） | 仅内网 |

### B. env 文件表

| 文件 | 用于 | 入库 | 备注 |
|---|---|---|---|
| `apps/api/.env` | host API（`make dev-api`） | 否 | 本地库名/连接的来源；与 `deploy/.env.dev` 可能漂移 |
| `deploy/.env.dev` | dev 后端容器 | 否 | compose `env_file` |
| `apps/admin-next/.env.development` | 本地 admin | **是** | 只允许公开变量；是本地 SSR 基址来源 |
| `apps/admin-next/.env.production` | admin 生产构建 | **是** | 只允许公开变量；不得放密钥 |
| `qa/.env.qa` | QA API / admin | 否 | 5433 / 6382 |
| `deploy/.env.prod` | 生产（VPS） | 否 | 不得复制到笔记本 |
| `deploy/.env.example` | 模板 | 是 | 变量不完整，见 V7 |

**规则**：env 文件只以文件名引用；任何文档、PR、聊天都不得粘贴其中的值。
`qa/compose.qa.yml` 内含明文 QA 口令（仅本地栈）；禁止复制或截图，整治另开变更。

### C. 卷与数据寿命

> `compose.yml` 里的 `db_data` / `redis_data` / `meili_data` 是 **compose key**，不是 Docker 真名。
> Docker 真名带项目前缀，例如 `joymini_nest_monorepo_db_data`、`joymini_nest_monorepo_redis_data`。
> 用 `docker inspect -f '{{range .Mounts}}{{.Name}}{{end}}' lucky-db` 确认，不要按短名找卷。

| 卷（Docker 真名） | 环境 | 删除方式 | 备注 |
|---|---|---|---|
| `joymini_nest_monorepo_db_data` | local | `make wipe` / `down -v` / `colima delete` | 本地库 `joy_mini` |
| `joymini_nest_monorepo_redis_data` | local | 同上 | AOF 开启 |
| `meili_data`（真名以 `docker inspect` 为准） | local | 同上 | 索引数据 |
| 声明 `lucky-db-qa-data`；当前实例挂匿名卷 | QA | `docker compose -f qa/compose.qa.yml down -v`（**对当前实例无效**，见 V9） | 与 dev 不共享 |
| 生产卷 | prod | 仅在 VPS 上操作 | 有每日备份，删除前必须确认 |

`colima stop` **不会**删除以上卷；`colima delete` 会。

### D. 备份与恢复

- 生产：`deploy/backup.sh` 每日 03:00；恢复用 `deploy/rollback.sh`。以 VPS 上的实际定时任务为准。
- 本地：默认无备份；`make wipe` 即删除。
- QA：`down -v` 即重置。
- **禁止**把生产 dump 直接还原到本地/QA；如确需，必须先脱敏 PII。

### E. DNS / hosts / tunnel

- 本地 dev 域名依赖 `/etc/hosts` 把 `admin-dev.joyminis.com`、`dev-api.joyminis.com` 等指向 `127.0.0.1`；证书由 mkcert 生成本地信任。
- `cloudflared.yml` 可把这些 dev 域名通过隧道发布到公网；隧道开着时“本地”可被外部访问，但数据仍在本地。
- 生产 DNS 在 Cloudflare；admin 是 Workers，API/blog 在 VPS。

### F. 旧文档冲突索引

| 文档 | 位置 | 冲突点 |
|---|---|---|
| `docs/RUNBOOK.md` | `:159` | nginx 只写 80，实际 80+443 |
| `docs/RUNBOOK.md` | `:162` | blog 3002，实际 4002 |
| `docs/read/getting-started/ONBOARDING_CN.md` | `:79-105` | `output:'export'` / middleware 仅开发 |
| `docs/blog/articles/admin-next/build-info-utilities.md` | `:20-24` | 宣称有环境展示 |
| `docs/AI-joymini/120-…md` | `:219-237` | QA API 4000 / Redis DB 15 |
| `docs/AI-joymini/92-AI核心链路-总纲.md` | `:186` | “生产库待核” |
| `docs/release-checklist.md` | `:70-88` | 未定义变量、路径与目标不一致 |

### G. 核验记录

| 时间 | 项目 | 结果 |
|---|---|---|
| 2026-11-28 | 本地 API health | `data.ok=true`，`data.commitSha=unknown`（统一信封） |
| 2026-11-28 | 生产 API health | `data.ok=true`，`data.commitSha=b8e4c1dc…`（统一信封） |
| 2026-11-28 | 本地库身份 | `joy_mini`，容器内端口 `5432`；宿主 `5432/tcp -> 0.0.0.0:5432` |
| 2026-11-28 | 本地 Redis | `6379/tcp -> 0.0.0.0:6379`；卷 `joymini_nest_monorepo_redis_data` |
| 2026-11-28 | QA API | 未启动（4102 无监听） |
| 2026-11-28 | QA DB | `lucky-db-qa` 在跑，但无 compose labels、挂匿名卷；`lucky-redis-qa` 未运行 |
| 2026-11-28 | 生产 admin | Worker `lucky-admin-next-prod`，路由 `admin.joyminis.com/*`；test 部署同一 Worker |
| 2026-11-28 | 生产 commitSha 分支归属 | `b8e4c1dc…` 仅在 `feat/kb-regression-gate-eval-token` |

> 每次改动环境拓扑后，在本表追加一行，并更新页首“最后核验”日期。
