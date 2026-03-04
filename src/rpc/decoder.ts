import {
  AuthError,
  ClientError,
  DecodingError,
  RateLimitError,
  RPCError,
  ServerError,
  UnknownRPCMethodError,
} from "../errors.js";

export enum RPCErrorCode {
  UNKNOWN = 0,
  INVALID_REQUEST = 400,
  UNAUTHORIZED = 401,
  FORBIDDEN = 403,
  NOT_FOUND = 404,
  RATE_LIMITED = 429,
  SERVER_ERROR = 500,
}

const ERROR_CODE_MESSAGES = new Map<number, { message: string; retryable: boolean }>([
  [RPCErrorCode.INVALID_REQUEST, { message: "Invalid request parameters.", retryable: false }],
  [
    RPCErrorCode.UNAUTHORIZED,
    { message: "Authentication required. Re-authenticate and retry.", retryable: false },
  ],
  [RPCErrorCode.FORBIDDEN, { message: "Insufficient permissions.", retryable: false }],
  [RPCErrorCode.NOT_FOUND, { message: "Requested resource not found.", retryable: false }],
  [RPCErrorCode.RATE_LIMITED, { message: "API rate limit exceeded.", retryable: true }],
  [RPCErrorCode.SERVER_ERROR, { message: "Server error. Retry later.", retryable: true }],
]);

export function stripAntiXssi(response: string): string {
  if (response.startsWith(")]}'")) {
    return response.replace(/^\)\]\}'\r?\n/, "");
  }
  return response;
}

export function parseChunkedResponse(response: string): unknown[] {
  if (!response.trim()) {
    return [];
  }

  const chunks: unknown[] = [];
  let skipped = 0;
  const lines = response.trim().split("\n");

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]?.trim() ?? "";
    if (!line) {
      continue;
    }

    const maybeByteCount = Number.parseInt(line, 10);
    if (!Number.isNaN(maybeByteCount)) {
      const jsonLine = lines[i + 1];
      if (!jsonLine) {
        skipped += 1;
        continue;
      }
      try {
        chunks.push(JSON.parse(jsonLine));
      } catch {
        skipped += 1;
      }
      i += 1;
      continue;
    }

    try {
      chunks.push(JSON.parse(line));
    } catch {
      skipped += 1;
    }
  }

  if (skipped > 0) {
    const errorRate = skipped / lines.length;
    if (errorRate > 0.1) {
      throw new DecodingError(
        `Response parsing failed: ${skipped} of ${lines.length} chunks malformed.`,
        { rawResponse: response },
      );
    }
  }

  return chunks;
}

export function collectRpcIds(chunks: unknown[]): string[] {
  const ids: string[] = [];

  for (const chunk of chunks) {
    if (!Array.isArray(chunk)) {
      continue;
    }

    const items = Array.isArray(chunk[0]) ? (chunk as unknown[]) : [chunk];
    for (const item of items) {
      if (!Array.isArray(item) || item.length < 2) {
        continue;
      }
      const marker = item[0];
      const id = item[1];
      if ((marker === "wrb.fr" || marker === "er") && typeof id === "string") {
        ids.push(id);
      }
    }
  }

  return ids;
}

function getErrorMessageForCode(code: number | null): string {
  if (code === null) {
    return "Unknown error occurred.";
  }
  const known = ERROR_CODE_MESSAGES.get(code);
  if (known) {
    return known.message;
  }
  if (code >= 400 && code < 500) {
    return `Client error ${code}.`;
  }
  if (code >= 500 && code < 600) {
    return `Server error ${code}.`;
  }
  return `Error code: ${code}`;
}

function containsUserDisplayableError(obj: unknown): boolean {
  if (typeof obj === "string") {
    return obj.includes("UserDisplayableError");
  }
  if (Array.isArray(obj)) {
    return obj.some((item) => containsUserDisplayableError(item));
  }
  if (obj && typeof obj === "object") {
    return Object.values(obj as Record<string, unknown>).some((value) =>
      containsUserDisplayableError(value),
    );
  }
  return false;
}

export function extractRpcResult(chunks: unknown[], rpcId: string): unknown {
  for (const chunk of chunks) {
    if (!Array.isArray(chunk)) {
      continue;
    }

    const items = Array.isArray(chunk[0]) ? (chunk as unknown[]) : [chunk];

    for (const item of items) {
      if (!Array.isArray(item) || item.length < 3) {
        continue;
      }

      const marker = item[0];
      const id = item[1];

      if (marker === "er" && id === rpcId) {
        const errorCode = typeof item[2] === "number" ? item[2] : null;
        const message = getErrorMessageForCode(errorCode);

        if (errorCode === 401 || errorCode === 403) {
          throw new AuthError(message, { methodId: rpcId, rpcCode: errorCode ?? undefined });
        }
        if (errorCode === 429) {
          throw new RateLimitError(message, {
            methodId: rpcId,
            rpcCode: errorCode,
          });
        }
        if (errorCode !== null && errorCode >= 500) {
          throw new ServerError(message, {
            methodId: rpcId,
            rpcCode: errorCode,
            statusCode: errorCode,
          });
        }
        if (errorCode !== null && errorCode >= 400) {
          throw new ClientError(message, {
            methodId: rpcId,
            rpcCode: errorCode,
            statusCode: errorCode,
          });
        }

        throw new RPCError(message, {
          methodId: rpcId,
          rpcCode: errorCode ?? undefined,
        });
      }

      if (marker === "wrb.fr" && id === rpcId) {
        const resultData = item[2];

        if (resultData === null && item.length > 5 && item[5] !== null) {
          if (containsUserDisplayableError(item[5])) {
            throw new RateLimitError(
              "API rate limit or quota exceeded. Please wait before retrying.",
              {
                methodId: rpcId,
                rpcCode: "USER_DISPLAYABLE_ERROR",
              },
            );
          }
        }

        if (typeof resultData === "string") {
          try {
            return JSON.parse(resultData);
          } catch {
            return resultData;
          }
        }

        return resultData;
      }
    }
  }

  return null;
}

export function decodeResponse(rawResponse: string, rpcId: string, allowNull = false): unknown {
  const cleaned = stripAntiXssi(rawResponse);
  const chunks = parseChunkedResponse(cleaned);
  const foundIds = collectRpcIds(chunks);
  const result = extractRpcResult(chunks, rpcId);

  if (result === null && !allowNull) {
    throw new UnknownRPCMethodError(`RPC response missing result for ${rpcId}.`, {
      methodId: rpcId,
      foundIds,
      rawResponse: cleaned,
    });
  }

  return result;
}
