export interface RPCErrorOptions {
  methodId?: string;
  rawResponse?: string;
  rpcCode?: string | number;
  foundIds?: string[];
}

export class NotebookLMError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

export class ValidationError extends NotebookLMError {}

export class ConfigurationError extends NotebookLMError {}

export class NetworkError extends NotebookLMError {
  methodId?: string;
  originalError?: unknown;

  constructor(message: string, options: { methodId?: string; originalError?: unknown } = {}) {
    super(message);
    this.methodId = options.methodId;
    this.originalError = options.originalError;
  }
}

export class RPCError extends NotebookLMError {
  methodId?: string;
  rawResponse?: string;
  rpcCode?: string | number;
  foundIds: string[];

  constructor(message: string, options: RPCErrorOptions = {}) {
    super(message);
    this.methodId = options.methodId;
    this.rawResponse = options.rawResponse?.slice(0, 500);
    this.rpcCode = options.rpcCode;
    this.foundIds = options.foundIds ?? [];
  }
}

export class DecodingError extends RPCError {}

export class UnknownRPCMethodError extends DecodingError {}

export class AuthError extends RPCError {
  recoverable = false;
}

export class RateLimitError extends RPCError {
  retryAfter?: number;

  constructor(
    message: string,
    options: RPCErrorOptions & { retryAfter?: number } = {},
  ) {
    super(message, options);
    this.retryAfter = options.retryAfter;
  }
}

export class ServerError extends RPCError {
  statusCode?: number;

  constructor(
    message: string,
    options: RPCErrorOptions & { statusCode?: number } = {},
  ) {
    super(message, options);
    this.statusCode = options.statusCode;
  }
}

export class ClientError extends RPCError {
  statusCode?: number;

  constructor(
    message: string,
    options: RPCErrorOptions & { statusCode?: number } = {},
  ) {
    super(message, options);
    this.statusCode = options.statusCode;
  }
}

export class RPCTimeoutError extends NetworkError {
  timeoutSeconds?: number;

  constructor(
    message: string,
    options: { timeoutSeconds?: number; methodId?: string; originalError?: unknown } = {},
  ) {
    super(message, options);
    this.timeoutSeconds = options.timeoutSeconds;
  }
}

export class NotebookError extends NotebookLMError {}

export class NotebookNotFoundError extends NotebookError {
  notebookId: string;

  constructor(notebookId: string) {
    super(`Notebook not found: ${notebookId}`);
    this.notebookId = notebookId;
  }
}

export class ChatError extends NotebookLMError {}

export class SourceError extends NotebookLMError {}

export class SourceAddError extends SourceError {
  url: string;
  cause?: unknown;

  constructor(url: string, options: { message?: string; cause?: unknown } = {}) {
    super(options.message ?? `Failed to add source: ${url}`);
    this.url = url;
    this.cause = options.cause;
  }
}

export class SourceNotFoundError extends SourceError {
  sourceId: string;

  constructor(sourceId: string) {
    super(`Source not found: ${sourceId}`);
    this.sourceId = sourceId;
  }
}

export class SourceProcessingError extends SourceError {
  sourceId: string;
  status: number;

  constructor(sourceId: string, status = 3, message?: string) {
    super(message ?? `Source ${sourceId} failed to process`);
    this.sourceId = sourceId;
    this.status = status;
  }
}

export class SourceTimeoutError extends SourceError {
  sourceId: string;
  timeoutSeconds: number;
  lastStatus: number | null;

  constructor(sourceId: string, timeoutSeconds: number, lastStatus: number | null = null) {
    const statusInfo = lastStatus !== null ? ` (last status: ${lastStatus})` : "";
    super(`Source ${sourceId} not ready after ${timeoutSeconds.toFixed(1)}s${statusInfo}`);
    this.sourceId = sourceId;
    this.timeoutSeconds = timeoutSeconds;
    this.lastStatus = lastStatus;
  }
}

export class ArtifactError extends NotebookLMError {}

export class ArtifactNotFoundError extends ArtifactError {
  artifactId: string;
  artifactType?: string;

  constructor(artifactId: string, artifactType?: string) {
    const typeInfo = artifactType ? `${artifactType} ` : "";
    super(`${typeInfo}artifact ${artifactId} not found`);
    this.artifactId = artifactId;
    this.artifactType = artifactType;
  }
}

export class ArtifactNotReadyError extends ArtifactError {
  artifactType: string;
  artifactId?: string;
  status?: string;

  constructor(artifactType: string, options: { artifactId?: string; status?: string } = {}) {
    const { artifactId, status } = options;
    let message: string;

    if (artifactId) {
      message = `${artifactType} artifact ${artifactId} is not ready`;
      if (status) {
        message += ` (status: ${status})`;
      }
    } else {
      message = `No completed ${artifactType} found`;
    }

    super(message);
    this.artifactType = artifactType;
    this.artifactId = artifactId;
    this.status = status;
  }
}

export class ArtifactParseError extends ArtifactError {
  artifactType: string;
  artifactId?: string;
  details?: string;
  cause?: unknown;

  constructor(
    artifactType: string,
    options: { artifactId?: string; details?: string; cause?: unknown } = {},
  ) {
    const { artifactId, details, cause } = options;
    let message = `Failed to parse ${artifactType} artifact`;
    if (artifactId) {
      message += ` ${artifactId}`;
    }
    if (details) {
      message += `: ${details}`;
    }

    super(message);
    this.artifactType = artifactType;
    this.artifactId = artifactId;
    this.details = details;
    this.cause = cause;
  }
}

export class ArtifactDownloadError extends ArtifactError {
  artifactType: string;
  artifactId?: string;
  details?: string;
  cause?: unknown;

  constructor(
    artifactType: string,
    options: { artifactId?: string; details?: string; cause?: unknown } = {},
  ) {
    const { artifactId, details, cause } = options;
    let message = `Failed to download ${artifactType} artifact`;
    if (artifactId) {
      message += ` ${artifactId}`;
    }
    if (details) {
      message += `: ${details}`;
    }

    super(message);
    this.artifactType = artifactType;
    this.artifactId = artifactId;
    this.details = details;
    this.cause = cause;
  }
}
