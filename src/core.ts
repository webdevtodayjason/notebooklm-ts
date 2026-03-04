import {
  AuthError,
  ClientError,
  NetworkError,
  RPCTimeoutError,
  RateLimitError,
  RPCError,
  ServerError,
} from "./errors.js";
import { AuthTokens } from "./auth.js";
import { buildRequestBody, encodeRpcRequest } from "./rpc/encoder.js";
import { BATCHEXECUTE_URL, RPCMethod } from "./rpc/types.js";
import { decodeResponse } from "./rpc/decoder.js";

const AUTH_ERROR_PATTERNS = [
  "authentication",
  "expired",
  "unauthorized",
  "login",
  "re-authenticate",
];

const MAX_CONVERSATION_CACHE_SIZE = 100;

export const DEFAULT_TIMEOUT_MS = 30_000;
export const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;

export interface CachedConversationTurn {
  query: string;
  answer: string;
  turnNumber: number;
}

function isAuthError(error: unknown): boolean {
  if (error instanceof AuthError) {
    return true;
  }

  if (
    error instanceof NetworkError ||
    error instanceof RPCTimeoutError ||
    error instanceof RateLimitError ||
    error instanceof ServerError ||
    error instanceof ClientError
  ) {
    return false;
  }

  if (error instanceof RPCError) {
    const message = error.message.toLowerCase();
    return AUTH_ERROR_PATTERNS.some((pattern) => message.includes(pattern));
  }

  return false;
}

export class ClientCore {
  auth: AuthTokens;
  private timeoutMs: number;
  private connectTimeoutMs: number;
  private refreshCallback?: () => Promise<AuthTokens>;
  private refreshRetryDelayMs: number;
  private refreshPromise: Promise<AuthTokens> | null = null;
  private opened = false;
  private reqIdCounter = 100000;
  private conversationCache = new Map<string, CachedConversationTurn[]>();

  constructor(
    auth: AuthTokens,
    options: {
      timeoutMs?: number;
      connectTimeoutMs?: number;
      refreshCallback?: () => Promise<AuthTokens>;
      refreshRetryDelayMs?: number;
    } = {},
  ) {
    this.auth = auth;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.refreshCallback = options.refreshCallback;
    this.refreshRetryDelayMs = options.refreshRetryDelayMs ?? 200;
  }

  async open(): Promise<void> {
    this.opened = true;
  }

  async close(): Promise<void> {
    this.opened = false;
  }

  get isOpen(): boolean {
    return this.opened;
  }

  get requestTimeoutMs(): number {
    return this.timeoutMs;
  }

  updateAuthHeaders(): void {
    // No-op for fetch-based transport; headers are built per request.
  }

  nextRequestId(): number {
    this.reqIdCounter += 100_000;
    return this.reqIdCounter;
  }

  cacheConversationTurn(
    conversationId: string,
    query: string,
    answer: string,
    turnNumber: number,
  ): void {
    if (!this.conversationCache.has(conversationId)) {
      while (this.conversationCache.size >= MAX_CONVERSATION_CACHE_SIZE) {
        const oldestKey = this.conversationCache.keys().next().value;
        if (!oldestKey) {
          break;
        }
        this.conversationCache.delete(oldestKey);
      }
      this.conversationCache.set(conversationId, []);
    }

    const turns = this.conversationCache.get(conversationId);
    if (!turns) {
      return;
    }

    turns.push({ query, answer, turnNumber });
  }

  getCachedConversation(conversationId: string): CachedConversationTurn[] {
    return this.conversationCache.get(conversationId) ?? [];
  }

  clearConversationCache(conversationId?: string): boolean {
    if (conversationId) {
      return this.conversationCache.delete(conversationId);
    }

    this.conversationCache.clear();
    return true;
  }

  async getSourceIds(notebookId: string): Promise<string[]> {
    const params = [notebookId, null, [2], null, 0];
    const notebookData = await this.rpcCall(
      RPCMethod.GET_NOTEBOOK,
      params,
      `/notebook/${notebookId}`,
    );

    const sourceIds: string[] = [];

    if (!Array.isArray(notebookData) || notebookData.length === 0) {
      return sourceIds;
    }

    const notebookInfo = Array.isArray(notebookData[0]) ? notebookData[0] : [];
    const sources = Array.isArray(notebookInfo[1]) ? notebookInfo[1] : [];

    for (const source of sources) {
      if (!Array.isArray(source) || source.length === 0) {
        continue;
      }

      const first = source[0];
      if (!Array.isArray(first) || first.length === 0) {
        continue;
      }

      const sid = first[0];
      if (typeof sid === "string") {
        sourceIds.push(sid);
      }
    }

    return sourceIds;
  }

  private buildUrl(method: RPCMethod, sourcePath: string): string {
    const params = new URLSearchParams({
      rpcids: method,
      "source-path": sourcePath,
      "f.sid": this.auth.sessionId,
      rt: "c",
    });
    return `${BATCHEXECUTE_URL}?${params.toString()}`;
  }

  private async postWithTimeout(url: string, body: string): Promise<Response> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      return await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
          Cookie: this.auth.cookieHeader,
        },
        body,
        signal: controller.signal,
      });
    } catch (error) {
      if ((error as Error).name === "AbortError") {
        throw new RPCTimeoutError("RPC request timed out.", {
          timeoutSeconds: this.timeoutMs / 1000,
          originalError: error,
        });
      }
      throw new NetworkError("Network request failed.", {
        originalError: error,
      });
    } finally {
      clearTimeout(timeout);
    }
  }

  async rpcCall(
    method: RPCMethod,
    params: unknown[],
    sourcePath = "/",
    allowNull = false,
    isRetry = false,
  ): Promise<unknown> {
    if (!this.opened) {
      throw new Error("Client not initialized. Call open() before API calls.");
    }

    const url = this.buildUrl(method, sourcePath);
    const rpcRequest = encodeRpcRequest(method, params);
    const body = buildRequestBody(rpcRequest, this.auth.csrfToken);

    let response: Response;
    try {
      response = await this.postWithTimeout(url, body);
    } catch (error) {
      if (!isRetry && this.refreshCallback && isAuthError(error)) {
        return this.tryRefreshAndRetry(method, params, sourcePath, allowNull, error);
      }
      throw error;
    }

    if (!response.ok) {
      const status = response.status;

      if (!isRetry && this.refreshCallback && (status === 401 || status === 403)) {
        return this.tryRefreshAndRetry(
          method,
          params,
          sourcePath,
          allowNull,
          new AuthError(`HTTP ${status} auth error`, { methodId: method }),
        );
      }

      if (status === 429) {
        const retryAfter = Number.parseInt(response.headers.get("retry-after") ?? "", 10);
        throw new RateLimitError(`Rate limited calling ${method}`, {
          methodId: method,
          retryAfter: Number.isNaN(retryAfter) ? undefined : retryAfter,
        });
      }

      if (status >= 500) {
        throw new ServerError(`Server error ${status} calling ${method}`, {
          methodId: method,
          statusCode: status,
        });
      }

      if (status >= 400) {
        throw new ClientError(`Client error ${status} calling ${method}`, {
          methodId: method,
          statusCode: status,
        });
      }

      throw new RPCError(`HTTP ${status} calling ${method}`, { methodId: method });
    }

    const text = await response.text();

    try {
      return decodeResponse(text, method, allowNull);
    } catch (error) {
      if (!isRetry && this.refreshCallback && isAuthError(error)) {
        return this.tryRefreshAndRetry(method, params, sourcePath, allowNull, error);
      }
      if (error instanceof RPCError) {
        throw error;
      }
      throw new RPCError(`Failed to decode response for ${method}: ${(error as Error).message}`, {
        methodId: method,
      });
    }
  }

  private async tryRefreshAndRetry(
    method: RPCMethod,
    params: unknown[],
    sourcePath: string,
    allowNull: boolean,
    originalError: unknown,
  ): Promise<unknown> {
    if (!this.refreshCallback) {
      throw originalError;
    }

    if (!this.refreshPromise) {
      this.refreshPromise = this.refreshCallback().finally(() => {
        this.refreshPromise = null;
      });
    }

    try {
      await this.refreshPromise;
    } catch {
      throw originalError;
    }

    if (this.refreshRetryDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.refreshRetryDelayMs));
    }

    return this.rpcCall(method, params, sourcePath, allowNull, true);
  }
}
