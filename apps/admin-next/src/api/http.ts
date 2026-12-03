import axios, {
  AxiosInstance,
  AxiosRequestConfig,
  AxiosResponse,
  CanceledError,
  InternalAxiosRequestConfig,
} from 'axios';
import type { ApiResponse, RequestConfig } from './types'; // 注意：这里不要写 .ts 后缀
import { useToastStore } from '@/store/useToastStore';

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * 403 禁用态。
 *
 * 页面必须区分「无权限/已禁用」与「请求失败」，所以 403 不能再被吞成
 * `undefined` 或普通 Error。保留 axios 形状的 response/status/code 字段，
 * 兼容既有按 `response.status` 判断的调用方。
 */
export class ForbiddenError extends Error {
  readonly status = 403;
  readonly code = 403;
  readonly statusCode = 403;
  readonly url?: string;
  readonly response?: { status: number; data?: unknown };

  constructor(
    message = '无权限执行该操作',
    url?: string,
    response?: { status: number; data?: unknown },
  ) {
    super(message);
    this.name = 'ForbiddenError';
    this.url = url;
    this.response = response;
  }
}

/**
 * 当前管理端真正请求的 API 基址。
 * 浏览器端走同源 `/api`；SSR 走内部地址。页面据此区分本地/远程面板。
 */
export function getApiBaseUrl(): string {
  return typeof window === 'undefined'
    ? process.env.INTERNAL_API_URL ||
        process.env.API_BASE_URL ||
        'http://localhost:3000/api'
    : process.env.NEXT_PUBLIC_API_BASE_URL || '/api';
}

/** 面板是否运行在本机（本地开发/本地预览）。 */
export function isLocalAdmin(): boolean {
  if (typeof window === 'undefined') {
    return /localhost|127\.0\.0\.1/.test(getApiBaseUrl());
  }
  return ['localhost', '127.0.0.1'].includes(window.location.hostname);
}

class HttpClient {
  private readonly instance: AxiosInstance;
  private requestQueue = new Set<string>();
  private pendingControllers = new Map<string, AbortController>();
  private inflightGetRequests = new Map<string, Promise<unknown>>();
  /** 防止多个并发 401 重复触发 toast + redirect */
  private _unauthorizedHandling = false;
  /** 单飞 refresh：并发 401 时只刷新一次 */
  private refreshPromise: Promise<string | null> | null = null;

  // 重试配置
  private readonly retryConfig = {
    maxRetries: process.env.NODE_ENV === 'test' ? 0 : 3, // 测试环境不重试
    retryDelay: (attemptIndex: number) =>
      process.env.NODE_ENV === 'test'
        ? 0 // 测试环境无延迟
        : Math.min(1000 * 2 ** attemptIndex, 30000),
    retryCondition: (error: any) => {
      // 测试环境不重试
      if (process.env.NODE_ENV === 'test') return false;
      // 网络错误或5xx服务器错误时重试
      return (
        !error.response ||
        (error.response.status >= 500 && error.response.status < 600)
      );
    },
  };

  constructor() {
    const baseURL = getApiBaseUrl();

    this.instance = axios.create({
      baseURL,
      timeout: typeof window === 'undefined' ? 5_000 : 120_000, // SSR环境使用更短的超时
      headers: {
        'Content-Type': 'application/json',
      },
    });

    this.setupInterceptors();
  }

  private setupInterceptors() {
    // 请求拦截
    this.instance.interceptors.request.use(
      (config: InternalAxiosRequestConfig) => {
        const skipRefresh = config.headers['x-skip-auth-refresh'];
        const method = (config.method || 'get').toLowerCase();

        // 1. token
        const token = this.getToken();
        if (token && !skipRefresh) {
          config.headers.Authorization = `Bearer ${token}`;
        }

        // 2. 语言
        const lang = this.getLanguage();
        if (lang) {
          config.headers['Accept-Language'] = lang;
        }

        // 3. 去重请求 key
        if (method !== 'get') {
          const key = this.genKey(config);
          if (this.requestQueue.has(key)) {
            const oldController = this.pendingControllers.get(key);
            if (oldController) {
              oldController.abort();
            }
            console.warn('[HTTP] duplicate request replaced:', key);
          }

          const controller = new AbortController();
          config.signal = controller.signal;
          this.pendingControllers.set(key, controller);
          this.requestQueue.add(key);
        }

        // 4. dev 日志
        if (process.env.NODE_ENV === 'development') {
          console.log(
            `[HTTP Request] ${config.method?.toUpperCase()} ${config.url}`,
            config.params || config.data || '',
          );
        }

        return config;
      },
      (error) => {
        console.error('[HTTP Request Error]', error);
        return Promise.reject(error);
      },
    );

    // 响应拦截
    this.instance.interceptors.response.use(
      async (res: AxiosResponse<ApiResponse>) => {
        const method = (res.config.method || 'get').toLowerCase();
        if (method !== 'get') {
          const key = this.genKey(res.config);
          this.requestQueue.delete(key);
          this.pendingControllers.delete(key);
        }

        if (process.env.NODE_ENV === 'development') {
          console.log(
            `[HTTP Response] ${res.config.method?.toUpperCase()} ${res.config.url}`,
            res.data,
          );
        }

        const { data } = res;
        // 这里按你的后台约定调整：10000 / 200 / 0 等
        if (data.code === 10000 || data.code === 200) {
          return res;
        }

        // 业务错误
        if (data.code === 401 || data.code === 40100) {
          const retryConfig = res.config as InternalAxiosRequestConfig & {
            _retry?: boolean;
          };
          // 已重试过则直接登出，防止无限 refresh 循环
          if (retryConfig._retry) {
            await this.handleUnauthorized();
            return Promise.reject(data);
          }
          return this.handle401AndRetry(retryConfig);
        }

        this.handleBizError(
          data,
          res.config as InternalAxiosRequestConfig & RequestConfig,
        );
        // 防止 unhandledrejection 事件被 Next.js dev overlay 捕获显示为红色堆栈。
        // toast 已提示用户；promise 仍是 rejected 状态，onError 回调正常触发。
        const bizRejection = Promise.reject(data);
        bizRejection.catch(() => {});
        return bizRejection;
      },
      async (error) => {
        if (error.config) {
          const method = (error.config.method || 'get').toLowerCase();
          if (method !== 'get') {
            const key = this.genKey(error.config);
            this.requestQueue.delete(key);
            this.pendingControllers.delete(key);
          }

          const config = error.config as InternalAxiosRequestConfig & {
            _retry?: boolean;
          };
          if (
            error.response?.status === 401 &&
            !config._retry &&
            !config.headers['x-skip-auth-refresh']
          ) {
            return this.handle401AndRetry(config);
          }
        }
        // handleHttpError 对 403 返回 ForbiddenError，让调用方拿到可区分的禁用态。
        const handledError = this.handleHttpError(error);
        // 防止 unhandledrejection 事件被 Next.js dev overlay 捕获显示为红色堆栈。
        // toast 已提示用户；promise 仍是 rejected 状态，调用侧 try-catch / onError 正常触发。
        const httpRejection = Promise.reject(handledError ?? error);
        httpRejection.catch(() => {});
        return httpRejection;
      },
    );
  }

  private genKey(config: AxiosRequestConfig) {
    const { method, url, params, data } = config;
    return `${method}-${url}-${JSON.stringify(params)}-${JSON.stringify(data)}`;
  }

  private getToken(): string | null {
    if (typeof window === 'undefined') return null;
    return localStorage.getItem('auth_token');
  }

  private getRefreshToken(): string | null {
    if (typeof window === 'undefined') return null;
    return localStorage.getItem('refresh_token');
  }

  private setAuthTokens(accessToken: string, refreshToken?: string) {
    if (typeof window === 'undefined') return;
    localStorage.setItem('auth_token', accessToken);
    if (refreshToken) {
      localStorage.setItem('refresh_token', refreshToken);
    }
  }

  private getLanguage(): string {
    if (typeof window === 'undefined') return 'en';
    return localStorage.getItem('lang') || 'en';
  }

  private handleBizError(
    data: ApiResponse,
    config?: InternalAxiosRequestConfig & RequestConfig,
  ) {
    // 401 单独处理，不再额外弹 toast
    if (data.code === 401 || data.code === 40100) {
      void this.handleUnauthorized();
      return;
    }

    // showError: false → 静默请求，不弹 toast
    if (config?.showError === false) return;

    const fallbackMap: Record<number, string> = {
      400: 'Bad Request',
      403: 'Forbidden',
      404: 'Not Found',
      500: 'Internal Server Error',
    };

    const msg =
      data.message || fallbackMap[data.code] || `业务错误（${data.code}）`;

    this.toastError(msg);
  }

  /**
   * 统一 HTTP 错误处理。
   *
   * 返回 ForbiddenError 表示 403 禁用态（调用方据此渲染禁用原因）；
   * 其余错误返回 undefined，调用方拿到的仍是原始 axios 错误。
   */
  private handleHttpError(error: any): ForbiddenError | undefined {
    if (axios.isCancel(error) || error instanceof CanceledError) {
      console.log('[HTTP] request cancelled:', error.message);
      return;
    }

    const reqConfig = error.config as
      | (InternalAxiosRequestConfig & RequestConfig)
      | undefined;

    if (error.response) {
      const { status, data } = error.response;

      if (status === 401) {
        // x-skip-auth-refresh 的内部请求（refresh / set-cookie / clear-cookie）
        // 即使有 x-skip-auth-refresh，如果 refresh 端点的 401 也应该触发登出
        if (!error.config?.headers?.['x-skip-auth-refresh']) {
          void this.handleUnauthorized();
        } else {
          // refresh 端点的 401 也触发登出，确保所有路径都能跳转到 /login
          void this.handleUnauthorized();
        }
        return;
      }

      // 403 权限错误：VIEWER 写操作预期会被拒绝，不弹 toast，但必须让调用方
      // 拿到可区分的错误，避免页面把禁用态当成成功。
      if (status === 403) {
        return new ForbiddenError(
          data?.message || error.message || '无权限执行该操作',
          error.config?.url,
          { status, data },
        );
      }

      // showError: false → 静默请求，不弹 toast
      if (reqConfig?.showError === false) return;

      const msg = data?.message || `Server Error: ${error.message}`;
      this.toastError(msg);
    } else if (error.request) {
      if (reqConfig?.showError === false) return;
      this.toastError('No response from server, please check your network');
    } else {
      if (reqConfig?.showError === false) return;
      this.toastError(error.message || 'Unexpected error occurred');
    }

    console.error('[HTTP Error]', error);
    return;
  }

  private async handleUnauthorized() {
    // 多个并发请求同时 401 时，只处理一次
    if (this._unauthorizedHandling) return;
    this._unauthorizedHandling = true;

    localStorage.removeItem('auth_token');
    localStorage.removeItem('refresh_token');

    if (window.location.pathname !== '/login') {
      this.toastError('Unauthorized, please log in again');
      // 必须先清除 HTTP-only Cookie，否则 middleware 看到 Cookie 还在，
      // 会把 /login 重定向回 /，导致 Sidebar polling 死循环
      await this.instance
        .post(
          '/v1/auth/admin/clear-cookie',
          {},
          { headers: { 'x-skip-auth-refresh': '1' } },
        )
        .catch(() => {}); // 忽略错误，清不掉也要跳转
      window.location.href = '/login';
    }

    queueMicrotask(() => {
      this._unauthorizedHandling = false;
    });
  }

  private async handle401AndRetry(
    config: InternalAxiosRequestConfig & { _retry?: boolean },
  ) {
    const accessToken = await this.refreshAccessToken();
    if (!accessToken) {
      // 防止多个并发 401 重复触发 handleUnauthorized（竞态条件）
      if (!this._unauthorizedHandling) {
        await this.handleUnauthorized();
      }
      return Promise.reject(new Error('Unauthorized'));
    }

    config._retry = true;
    config.headers.Authorization = `Bearer ${accessToken}`;
    return this.instance.request(config);
  }

  private async refreshAccessToken(): Promise<string | null> {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    const refreshToken = this.getRefreshToken();
    if (!refreshToken) {
      return null;
    }

    this.refreshPromise = (async () => {
      try {
        const refreshRes = await this.instance.post<
          ApiResponse<{
            tokens: { accessToken: string; refreshToken: string };
          }>
        >(
          '/v1/auth/admin/refresh',
          { refreshToken },
          {
            headers: {
              'x-skip-auth-refresh': '1',
            },
          },
        );

        const newAccessToken = refreshRes.data.data.tokens.accessToken;
        const newRefreshToken = refreshRes.data.data.tokens.refreshToken;
        this.setAuthTokens(newAccessToken, newRefreshToken);

        // 同步刷新 HTTP-only cookie，SSR 中间件可继续读到有效 token
        await this.instance
          .post(
            '/v1/auth/admin/set-cookie',
            { token: newAccessToken },
            { headers: { 'x-skip-auth-refresh': '1' } },
          )
          .catch((e) => {
            console.warn('[HTTP] set-cookie after refresh failed', e);
          });

        return newAccessToken;
      } catch {
        return null;
      } finally {
        this.refreshPromise = null;
      }
    })();

    return this.refreshPromise;
  }

  private toastError(message: string) {
    const { addToast } = useToastStore.getState();
    addToast('error', message);
  }

  private traceRequest<T>(
    _method: string,
    _url: string,
    _config: RequestConfig | undefined,
    fn: () => Promise<T>,
  ): Promise<T> {
    return fn();
  }

  private async withRetry<T>(
    operation: () => Promise<T>,
    retryConfig = this.retryConfig,
  ): Promise<T> {
    let lastError: any;

    for (let attempt = 0; attempt <= retryConfig.maxRetries; attempt++) {
      try {
        return await operation();
      } catch (error) {
        lastError = error;

        // 403 权限错误：不重试、不吞成成功。抛 ForbiddenError，页面据此渲染禁用态。
        if ((error as any)?.response?.status === 403) {
          throw error instanceof ForbiddenError
            ? error
            : new ForbiddenError(
                (error as any)?.response?.data?.message ||
                  (error as any)?.message ||
                  '无权限执行该操作',
                (error as any)?.config?.url,
                (error as any)?.response,
              );
        }

        // 检查是否应该重试
        if (
          attempt === retryConfig.maxRetries ||
          !retryConfig.retryCondition(error)
        ) {
          throw error;
        }

        // 等待重试延迟
        const delay = retryConfig.retryDelay(attempt);
        await new Promise((resolve) => setTimeout(resolve, delay));

        console.log(
          `[HTTP] Retrying request (attempt ${attempt + 1}/${retryConfig.maxRetries})`,
        );
      }
    }

    throw lastError;
  }

  public async get<T = any>(
    url: string,
    params?: any,
    config?: AxiosRequestConfig & RequestConfig,
  ): Promise<T> {
    const mergedConfig = {
      params,
      ...config,
    };
    const key = this.genKey({
      method: 'get',
      url,
      params: mergedConfig.params,
      data: mergedConfig.data,
    });

    const existing = this.inflightGetRequests.get(key);
    if (existing) {
      return existing as Promise<T>;
    }

    const requestPromise = this.traceRequest('get', url, config, async () => {
      return this.withRetry(() =>
        this.instance
          .get<ApiResponse<T>>(url, mergedConfig)
          .then((res) => res.data.data),
      ).finally(() => {
        this.inflightGetRequests.delete(key);
      });
    });

    // 防止 unhandledrejection 事件被 Next.js dev overlay 捕获显示为红色堆栈。
    // promise 仍然是 rejected 状态，useRequest 的 onError 回调正常触发。
    requestPromise.catch(() => {});

    this.inflightGetRequests.set(key, requestPromise);
    return requestPromise;
  }

  public async post<T = any>(
    url: string,
    data?: any,
    config?: AxiosRequestConfig & RequestConfig,
  ): Promise<T> {
    const res = await this.traceRequest('post', url, config, () =>
      this.withRetry(() =>
        this.instance.post<ApiResponse<T>>(url, data, config),
      ),
    );
    return res.data.data;
  }

  public async put<T = any>(
    url: string,
    data?: any,
    config?: AxiosRequestConfig & RequestConfig,
  ): Promise<T> {
    const res = await this.traceRequest('put', url, config, () =>
      this.withRetry(() =>
        this.instance.put<ApiResponse<T>>(url, data, config),
      ),
    );
    return res.data.data;
  }

  public async patch<T = any>(
    url: string,
    data?: any,
    config?: AxiosRequestConfig & RequestConfig,
  ): Promise<T> {
    const res = await this.traceRequest('patch', url, config, () =>
      this.withRetry(() =>
        this.instance.patch<ApiResponse<T>>(url, data, config),
      ),
    );
    return res.data.data;
  }

  public async delete<T = any>(
    url: string,
    config?: AxiosRequestConfig & RequestConfig,
  ): Promise<T> {
    const res = await this.traceRequest('delete', url, config, () =>
      this.withRetry(() => this.instance.delete<ApiResponse<T>>(url, config)),
    );
    return res.data.data;
  }

  public async upload<T = any>(
    url: string,
    file: File | FormData,
    onProgress?: (percent: number) => void,
    config?: RequestConfig & { extraFields?: Record<string, string> },
  ): Promise<T> {
    const formData = file instanceof FormData ? file : new FormData();
    if (file instanceof File) formData.append('file', file);

    // Append extra form fields (e.g., articleId)
    if (config?.extraFields) {
      for (const [key, value] of Object.entries(config.extraFields)) {
        if (value) formData.append(key, value);
      }
    }

    const res = await this.traceRequest('post', url, config, () =>
      this.instance.post<ApiResponse<T>>(url, formData, {
        ...config,
        headers: { 'Content-Type': 'multipart/form-data' },
        onUploadProgress: (e_1) => {
          if (onProgress && e_1.total) {
            const percent_1 = Math.round((e_1.loaded * 100) / e_1.total);
            onProgress(percent_1);
          }
        },
      }),
    );
    return res.data.data;
  }

  public async download(
    url: string,
    filename = 'download',
    config?: RequestConfig,
  ): Promise<void> {
    const res = await this.traceRequest('get', url, config, () =>
      this.instance.get(url, { responseType: 'blob', ...config }),
    );
    const blob = new Blob([res.data]);
    const link = document.createElement('a');
    link.href = window.URL.createObjectURL(blob);
    link.download = filename;
    link.click();
    window.URL.revokeObjectURL(link.href);
  }
}

export const http = new HttpClient();
export default http;
