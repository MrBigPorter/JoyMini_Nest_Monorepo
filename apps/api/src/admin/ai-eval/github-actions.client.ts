import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sign } from 'jsonwebtoken';

const GITHUB_API_BASE = 'https://api.github.com';
const GITHUB_API_VERSION = '2022-11-28';
const REQUEST_TIMEOUT_MS = 10_000;
const APP_JWT_TTL_SECONDS = 9 * 60;
const INSTALLATION_TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;
/** GitHub 的 created_at 与本机时钟可能有几秒偏差，关联运行时放宽。 */
const RUN_ASSOCIATION_CLOCK_SKEW_MS = 60 * 1000;

/**
 * GitHub Actions 调用错误。
 *
 * 只携带 HTTP 状态与可读信息，绝不包含 token、私钥或安装令牌原文。
 */
export class GithubApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'GithubApiError';
  }
}

interface InstallationTokenCache {
  token: string;
  /** 早于真实过期时间 5 分钟，避免边界上使用即将失效的令牌。 */
  validUntil: number;
}

/** `eval-regression.yml` 的 workflow_dispatch 入参（与 workflow 定义保持一致）。 */
export interface EvalRegressionDispatchInputs {
  docIds: string[];
  baseRunId: string;
  kinds: string[];
  baseUrl: string;
}

export interface GithubWorkflowRun {
  id: number;
  status: string;
  conclusion: string | null;
  html_url: string;
  created_at: string;
}

interface GithubRunsResponse {
  workflow_runs?: Array<{
    id?: number;
    status?: string;
    conclusion?: string | null;
    html_url?: string;
    created_at?: string;
  }>;
}

const DEFAULT_EVAL_REGRESSION_REPO = 'MrBigPorter/JoyMini_Nest_Monorepo';
const DEFAULT_EVAL_REGRESSION_REF = 'main';
const EVAL_REGRESSION_WORKFLOW = 'eval-regression.yml';

/**
 * GitHub Actions API 客户端。
 *
 * 凭据只从服务端配置读取：优先 `GITHUB_ACTIONS_TOKEN`（细粒度 PAT），
 * 否则用 GitHub App 私钥签 RS256 JWT 换取安装 token 并缓存。
 */
@Injectable()
export class GithubActionsClient {
  private readonly logger = new Logger(GithubActionsClient.name);
  private installationToken: InstallationTokenCache | null = null;
  private pendingToken: Promise<string> | null = null;

  constructor(private readonly config: ConfigService) {}

  /** 返回可用于 GitHub API 的令牌；PAT 优先，否则换取并缓存安装 token。 */
  async getToken(): Promise<string> {
    const pat = this.config.get<string>('GITHUB_ACTIONS_TOKEN');
    if (pat) {
      return pat;
    }

    const cached = this.installationToken;
    if (cached && Date.now() < cached.validUntil) {
      return cached.token;
    }

    if (!this.pendingToken) {
      this.pendingToken = this.exchangeInstallationToken().finally(() => {
        this.pendingToken = null;
      });
    }
    return this.pendingToken;
  }

  private async exchangeInstallationToken(): Promise<string> {
    const appId = this.config.get<string>('GITHUB_APP_ID');
    const installationId = this.config.get<string>(
      'GITHUB_APP_INSTALLATION_ID',
    );
    const privateKeyBase64 = this.config.get<string>(
      'GITHUB_APP_PRIVATE_KEY_BASE64',
    );

    if (!appId || !installationId || !privateKeyBase64) {
      throw new GithubApiError(
        'GitHub App credentials are not configured (GITHUB_APP_ID / GITHUB_APP_INSTALLATION_ID / GITHUB_APP_PRIVATE_KEY_BASE64)',
      );
    }

    let privateKey: string;
    try {
      privateKey = Buffer.from(privateKeyBase64, 'base64').toString('utf8');
    } catch {
      throw new GithubApiError('GitHub App private key could not be decoded');
    }

    const now = Math.floor(Date.now() / 1000);
    const appJwt = sign(
      { iat: now - 60, exp: now + APP_JWT_TTL_SECONDS, iss: appId },
      privateKey,
      { algorithm: 'RS256' },
    );

    const response = await fetch(
      `${GITHUB_API_BASE}/app/installations/${installationId}/access_tokens`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${appJwt}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': GITHUB_API_VERSION,
          'User-Agent': 'JoyMini-Admin',
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );

    if (!response.ok) {
      throw new GithubApiError(
        `GitHub App token exchange failed (HTTP ${response.status})`,
        response.status,
      );
    }

    const body = (await response.json()) as {
      token?: string;
      expires_at?: string;
    };
    if (!body.token) {
      throw new GithubApiError('GitHub App token exchange returned no token');
    }

    const expiresAt = body.expires_at
      ? Date.parse(body.expires_at)
      : Date.now() + 60 * 60 * 1000;
    this.installationToken = {
      token: body.token,
      validUntil: expiresAt - INSTALLATION_TOKEN_REFRESH_MARGIN_MS,
    };
    this.logger.log('Refreshed GitHub App installation token');
    return body.token;
  }

  /** 派发一次子集回归；仓库、workflow 与 ref 全部来自服务端配置。 */
  async dispatchEvalRegression(
    inputs: EvalRegressionDispatchInputs,
  ): Promise<void> {
    await this.request(
      `/repos/${this.repo()}/actions/workflows/${EVAL_REGRESSION_WORKFLOW}/dispatches`,
      {
        method: 'POST',
        body: JSON.stringify({
          ref: this.ref(),
          inputs: {
            scope: 'subset',
            doc_ids: inputs.docIds.join(','),
            base_run_id: inputs.baseRunId,
            kinds: inputs.kinds.join(','),
            base_url: inputs.baseUrl,
          },
        }),
      },
    );
  }

  /** 找到 `afterIso` 之后创建的最新一次运行；派发后用于回写 run id。 */
  async findRunAfter(afterIso: string): Promise<GithubWorkflowRun | null> {
    const after = Date.parse(afterIso) - RUN_ASSOCIATION_CLOCK_SKEW_MS;
    const runs = await this.listRuns();
    const matched = runs
      .filter((run) => Date.parse(run.created_at) >= after)
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    return matched[0] ?? null;
  }

  /** 仓库里正在排队或运行的回归（含开发手动触发的全量）。 */
  async findActiveRuns(): Promise<GithubWorkflowRun[]> {
    const runs = await this.listRuns();
    return runs.filter(
      (run) => run.status === 'queued' || run.status === 'in_progress',
    );
  }

  /** 读取单次运行，供定时任务同步状态。 */
  async getRun(runId: string): Promise<GithubWorkflowRun> {
    const body = await this.request<{
      id?: number;
      status?: string;
      conclusion?: string | null;
      html_url?: string;
      created_at?: string;
    }>(`/repos/${this.repo()}/actions/runs/${runId}`);

    if (!body?.id || !body.status || !body.html_url || !body.created_at) {
      throw new GithubApiError(
        'GitHub run response is missing required fields',
      );
    }
    return {
      id: body.id,
      status: body.status,
      conclusion: body.conclusion ?? null,
      html_url: body.html_url,
      created_at: body.created_at,
    };
  }

  private repo(): string {
    return (
      this.config.get<string>('EVAL_TRIGGER_REPO') ||
      DEFAULT_EVAL_REGRESSION_REPO
    );
  }

  private ref(): string {
    return (
      this.config.get<string>('EVAL_TRIGGER_REF') || DEFAULT_EVAL_REGRESSION_REF
    );
  }

  private async listRuns(): Promise<GithubWorkflowRun[]> {
    const body = await this.request<GithubRunsResponse>(
      `/repos/${this.repo()}/actions/workflows/${EVAL_REGRESSION_WORKFLOW}/runs?event=workflow_dispatch&branch=${encodeURIComponent(this.ref())}&per_page=20`,
    );

    return (body?.workflow_runs ?? [])
      .filter(
        (
          run,
        ): run is {
          id: number;
          status: string;
          conclusion?: string | null;
          html_url: string;
          created_at: string;
        } =>
          typeof run.id === 'number' &&
          typeof run.status === 'string' &&
          typeof run.html_url === 'string' &&
          typeof run.created_at === 'string',
      )
      .map((run) => ({
        id: run.id,
        status: run.status,
        conclusion: run.conclusion ?? null,
        html_url: run.html_url,
        created_at: run.created_at,
      }));
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const token = await this.getToken();

    let response: Response;
    try {
      response = await fetch(`${GITHUB_API_BASE}${path}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
          'X-GitHub-Api-Version': GITHUB_API_VERSION,
          'User-Agent': 'JoyMini-Admin',
          ...(init?.headers as Record<string, string> | undefined),
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      const timedOut =
        error instanceof Error &&
        (error.name === 'TimeoutError' || error.name === 'AbortError');
      throw new GithubApiError(
        timedOut
          ? 'GitHub API request timed out'
          : 'GitHub API request failed before receiving a response',
      );
    }

    if (!response.ok) {
      const message = await this.readErrorMessage(response);
      throw new GithubApiError(
        `GitHub API request failed (HTTP ${response.status})${message ? `: ${message}` : ''}`,
        response.status,
      );
    }

    if (response.status === 204) {
      return undefined as T;
    }
    return (await response.json()) as T;
  }

  /** 只取 GitHub 的 `message` 字段；响应体不可解析时返回 undefined。 */
  private async readErrorMessage(
    response: Response,
  ): Promise<string | undefined> {
    try {
      const body = (await response.json()) as { message?: unknown };
      if (typeof body.message === 'string') {
        return body.message.slice(0, 200);
      }
    } catch {
      // 忽略不可解析的响应体
    }
    return undefined;
  }
}
