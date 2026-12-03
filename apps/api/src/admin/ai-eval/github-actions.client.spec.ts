import { ConfigService } from '@nestjs/config';
import { generateKeyPairSync } from 'node:crypto';
import { verify } from 'jsonwebtoken';
import { GithubActionsClient, GithubApiError } from './github-actions.client';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});
const privateKeyBase64 = Buffer.from(privateKey).toString('base64');

function config(values: Record<string, string>): ConfigService {
  return {
    get: (key: string) => values[key],
  } as unknown as ConfigService;
}

function run(id: number, status: string, createdAt = '2026-12-04T10:00:00Z') {
  return {
    id,
    status,
    conclusion: status === 'completed' ? 'success' : null,
    html_url: `https://github.com/org/repo/actions/runs/${id}`,
    created_at: createdAt,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

describe('GithubActionsClient token resolution', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('prefers the fine-grained PAT when configured', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    const client = new GithubActionsClient(
      config({ GITHUB_ACTIONS_TOKEN: 'ghp_pat' }),
    );

    await expect(client.getToken()).resolves.toBe('ghp_pat');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('exchanges a signed App JWT for an installation token', async () => {
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(jsonResponse({ token: 'ghs_install' }));
    const client = new GithubActionsClient(
      config({
        GITHUB_APP_ID: '12345',
        GITHUB_APP_INSTALLATION_ID: '67890',
        GITHUB_APP_PRIVATE_KEY_BASE64: privateKeyBase64,
      }),
    );

    await expect(client.getToken()).resolves.toBe('ghs_install');

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      'https://api.github.com/app/installations/67890/access_tokens',
    );
    expect(init.method).toBe('POST');

    const authHeader = (init.headers as Record<string, string>).Authorization;
    expect(authHeader.startsWith('Bearer ')).toBe(true);
    const payload = verify(authHeader.slice('Bearer '.length), publicKey, {
      algorithms: ['RS256'],
    }) as Record<string, unknown>;
    expect(payload.iss).toBe('12345');
    expect(typeof payload.exp).toBe('number');
    expect(typeof payload.iat).toBe('number');
  });

  it('caches the installation token until shortly before expiry', async () => {
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        jsonResponse({ token: 'ghs_cached', expires_at: expiresAt }),
      );
    const client = new GithubActionsClient(
      config({
        GITHUB_APP_ID: '1',
        GITHUB_APP_INSTALLATION_ID: '2',
        GITHUB_APP_PRIVATE_KEY_BASE64: privateKeyBase64,
      }),
    );

    await expect(client.getToken()).resolves.toBe('ghs_cached');
    await expect(client.getToken()).resolves.toBe('ghs_cached');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('refreshes the installation token once it is within 5 minutes of expiry', async () => {
    const soon = new Date(Date.now() + 60 * 1000).toISOString();
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({ token: 'ghs_first', expires_at: soon }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          token: 'ghs_second',
          expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        }),
      );
    const client = new GithubActionsClient(
      config({
        GITHUB_APP_ID: '1',
        GITHUB_APP_INSTALLATION_ID: '2',
        GITHUB_APP_PRIVATE_KEY_BASE64: privateKeyBase64,
      }),
    );

    await expect(client.getToken()).resolves.toBe('ghs_first');
    await expect(client.getToken()).resolves.toBe('ghs_second');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('shares one exchange across concurrent callers', async () => {
    let release!: (value: Response) => void;
    const gate = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockReturnValue(gate);
    const client = new GithubActionsClient(
      config({
        GITHUB_APP_ID: '1',
        GITHUB_APP_INSTALLATION_ID: '2',
        GITHUB_APP_PRIVATE_KEY_BASE64: privateKeyBase64,
      }),
    );

    const first = client.getToken();
    const second = client.getToken();
    release(jsonResponse({ token: 'ghs_shared' }));

    await expect(Promise.all([first, second])).resolves.toEqual([
      'ghs_shared',
      'ghs_shared',
    ]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('fails with a readable error when neither credential is configured', async () => {
    const client = new GithubActionsClient(config({}));

    await expect(client.getToken()).rejects.toBeInstanceOf(GithubApiError);
    await expect(client.getToken()).rejects.toThrow(
      /GitHub App credentials are not configured/,
    );
  });

  it('dispatches a subset run using server-side repo/ref and derived inputs', async () => {
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(jsonResponse(null, 204));
    const client = new GithubActionsClient(
      config({
        GITHUB_ACTIONS_TOKEN: 'ghp_pat',
        EVAL_TRIGGER_REPO: 'org/repo',
        EVAL_TRIGGER_REF: 'release',
      }),
    );

    await client.dispatchEvalRegression({
      docIds: ['doc-a', 'doc-b'],
      baseRunId: 'run-1',
      kinds: ['knowledge', 'multi'],
      baseUrl: 'https://api.example.com/api',
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      'https://api.github.com/repos/org/repo/actions/workflows/eval-regression.yml/dispatches',
    );
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({
      ref: 'release',
      inputs: {
        scope: 'subset',
        doc_ids: 'doc-a,doc-b',
        base_run_id: 'run-1',
        kinds: 'knowledge,multi',
        base_url: 'https://api.example.com/api',
      },
    });
  });

  it('maps a failed dispatch to an error with the HTTP status', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(jsonResponse({ message: 'Bad credentials' }, 401));
    const client = new GithubActionsClient(
      config({ GITHUB_ACTIONS_TOKEN: 'ghp_pat' }),
    );

    const error = await client
      .dispatchEvalRegression({
        docIds: ['doc-a'],
        baseRunId: 'run-1',
        kinds: ['knowledge'],
        baseUrl: 'https://api.example.com/api',
      })
      .catch((err: unknown) => err);

    expect(error).toBeInstanceOf(GithubApiError);
    expect((error as GithubApiError).status).toBe(401);
    expect((error as GithubApiError).message).toContain('Bad credentials');
    expect((error as GithubApiError).message).not.toContain('ghp_pat');
  });

  it('reports a timeout distinctly from other transport failures', async () => {
    const timeout = new Error('signal timed out');
    timeout.name = 'TimeoutError';
    jest.spyOn(globalThis, 'fetch').mockRejectedValue(timeout);
    const client = new GithubActionsClient(
      config({ GITHUB_ACTIONS_TOKEN: 'ghp_pat' }),
    );

    await expect(client.findActiveRuns()).rejects.toThrow(/timed out/);
  });

  it('returns only queued and in-progress runs', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({
        workflow_runs: [
          run(1, 'queued'),
          run(2, 'in_progress'),
          run(3, 'completed'),
          run(4, 'waiting'),
        ],
      }),
    );
    const client = new GithubActionsClient(
      config({ GITHUB_ACTIONS_TOKEN: 'ghp_pat' }),
    );

    await expect(client.findActiveRuns()).resolves.toEqual([
      expect.objectContaining({ id: 1, status: 'queued' }),
      expect.objectContaining({ id: 2, status: 'in_progress' }),
    ]);
  });

  it('associates the newest run created after the dispatch time', async () => {
    const after = '2026-12-04T10:00:00Z';
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({
        workflow_runs: [
          run(1, 'completed', '2026-12-04T09:59:00Z'),
          run(2, 'queued', '2026-12-04T10:00:05Z'),
          run(3, 'queued', '2026-12-04T10:00:30Z'),
        ],
      }),
    );
    const client = new GithubActionsClient(
      config({ GITHUB_ACTIONS_TOKEN: 'ghp_pat' }),
    );

    const found = await client.findRunAfter(after);
    expect(found?.id).toBe(3);
  });

  it('tolerates a minute of clock skew when associating a run', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({
        workflow_runs: [run(9, 'queued', '2026-12-04T09:59:30Z')],
      }),
    );
    const client = new GithubActionsClient(
      config({ GITHUB_ACTIONS_TOKEN: 'ghp_pat' }),
    );

    const found = await client.findRunAfter('2026-12-04T10:00:00Z');
    expect(found?.id).toBe(9);
  });

  it('returns null when no run was created after the dispatch time', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        jsonResponse({
          workflow_runs: [run(1, 'queued', '2026-12-04T09:00:00Z')],
        }),
      );
    const client = new GithubActionsClient(
      config({ GITHUB_ACTIONS_TOKEN: 'ghp_pat' }),
    );

    await expect(
      client.findRunAfter('2026-12-04T10:00:00Z'),
    ).resolves.toBeNull();
  });

  it('reads a single run for status syncing', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({
        id: 42,
        status: 'completed',
        conclusion: 'success',
        html_url: 'https://github.com/org/repo/actions/runs/42',
        created_at: '2026-12-04T10:00:00Z',
      }),
    );
    const client = new GithubActionsClient(
      config({ GITHUB_ACTIONS_TOKEN: 'ghp_pat' }),
    );

    await expect(client.getRun('42')).resolves.toEqual({
      id: 42,
      status: 'completed',
      conclusion: 'success',
      html_url: 'https://github.com/org/repo/actions/runs/42',
      created_at: '2026-12-04T10:00:00Z',
    });
  });

  it('rejects a run response missing required fields', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(jsonResponse({ id: 42, status: 'queued' }));
    const client = new GithubActionsClient(
      config({ GITHUB_ACTIONS_TOKEN: 'ghp_pat' }),
    );

    await expect(client.getRun('42')).rejects.toThrow(GithubApiError);
  });

  it('maps a non-2xx exchange to an error that carries the status', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(jsonResponse({ message: 'Bad credentials' }, 401));
    const client = new GithubActionsClient(
      config({
        GITHUB_APP_ID: '1',
        GITHUB_APP_INSTALLATION_ID: '2',
        GITHUB_APP_PRIVATE_KEY_BASE64: privateKeyBase64,
      }),
    );

    const error = await client.getToken().catch((err: unknown) => err);
    expect(error).toBeInstanceOf(GithubApiError);
    expect((error as GithubApiError).status).toBe(401);
    expect((error as GithubApiError).message).not.toMatch(/ghs_|Bearer/);
  });
});
