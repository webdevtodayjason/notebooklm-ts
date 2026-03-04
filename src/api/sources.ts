import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";

import { ClientCore } from "../core.js";
import {
  SourceAddError,
  SourceNotFoundError,
  SourceProcessingError,
  SourceTimeoutError,
  ValidationError,
} from "../errors.js";
import { RPCMethod, UPLOAD_URL } from "../rpc/types.js";
import {
  isSourceError,
  isSourceReady,
  parseSourceFromApiResponse,
  parseSourceFromNotebookListEntry,
  type Source,
  type SourceFulltext,
  SourceStatus,
} from "../types.js";
import { isYoutubeUrl } from "../url-utils.js";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractAllText(data: unknown, maxDepth = 100): string[] {
  if (maxDepth <= 0) {
    return [];
  }

  if (typeof data === "string") {
    return data ? [data] : [];
  }

  if (!Array.isArray(data)) {
    return [];
  }

  const out: string[] = [];
  for (const item of data) {
    out.push(...extractAllText(item, maxDepth - 1));
  }
  return out;
}

function extractFirstStringRecursively(data: unknown): string | null {
  if (typeof data === "string") {
    return data;
  }
  if (Array.isArray(data) && data.length > 0) {
    return extractFirstStringRecursively(data[0]);
  }
  return null;
}

export class SourcesAPI {
  private core: ClientCore;

  constructor(core: ClientCore) {
    this.core = core;
  }

  async list(notebookId: string): Promise<Source[]> {
    const params = [notebookId, null, [2], null, 0];
    const notebook = await this.core.rpcCall(
      RPCMethod.GET_NOTEBOOK,
      params,
      `/notebook/${notebookId}`,
    );

    if (!Array.isArray(notebook) || notebook.length === 0) {
      return [];
    }

    const nbInfo = Array.isArray(notebook[0]) ? notebook[0] : [];
    const sourcesList = Array.isArray(nbInfo[1]) ? nbInfo[1] : [];

    const sources: Source[] = [];
    for (const src of sourcesList) {
      const parsed = parseSourceFromNotebookListEntry(src);
      if (parsed) {
        sources.push(parsed);
      }
    }

    return sources;
  }

  async get(notebookId: string, sourceId: string): Promise<Source | null> {
    const sources = await this.list(notebookId);
    return sources.find((s) => s.id === sourceId) ?? null;
  }

  async waitUntilReady(
    notebookId: string,
    sourceId: string,
    timeoutSeconds = 120,
    initialIntervalSeconds = 1,
    maxIntervalSeconds = 10,
    backoffFactor = 1.5,
  ): Promise<Source> {
    const start = Date.now();
    let interval = initialIntervalSeconds;
    let lastStatus: number | null = null;

    while (true) {
      const elapsedSeconds = (Date.now() - start) / 1000;
      if (elapsedSeconds >= timeoutSeconds) {
        throw new SourceTimeoutError(sourceId, timeoutSeconds, lastStatus);
      }

      const source = await this.get(notebookId, sourceId);
      if (!source) {
        throw new SourceNotFoundError(sourceId);
      }

      lastStatus = source.status;

      if (isSourceReady(source)) {
        return source;
      }

      if (isSourceError(source)) {
        throw new SourceProcessingError(sourceId, source.status);
      }

      const remaining = timeoutSeconds - (Date.now() - start) / 1000;
      if (remaining <= 0) {
        throw new SourceTimeoutError(sourceId, timeoutSeconds, lastStatus);
      }

      const sleepSeconds = Math.min(interval, remaining);
      await sleep(sleepSeconds * 1000);
      interval = Math.min(interval * backoffFactor, maxIntervalSeconds);
    }
  }

  async waitForSources(
    notebookId: string,
    sourceIds: string[],
    timeoutSeconds = 120,
  ): Promise<Source[]> {
    return Promise.all(
      sourceIds.map((sourceId) => this.waitUntilReady(notebookId, sourceId, timeoutSeconds)),
    );
  }

  async addUrl(
    notebookId: string,
    url: string,
    wait = false,
    waitTimeoutSeconds = 120,
  ): Promise<Source> {
    let result: unknown;

    try {
      const videoId = this.extractYoutubeVideoId(url);
      if (videoId) {
        result = await this.addYoutubeSource(notebookId, url);
      } else {
        if (isYoutubeUrl(url)) {
          // If hostname is YouTube but ID extraction failed, still try as generic URL.
          result = await this.addUrlSource(notebookId, url);
        } else {
          result = await this.addUrlSource(notebookId, url);
        }
      }
    } catch (error) {
      throw new SourceAddError(url, { cause: error });
    }

    if (result === null || result === undefined) {
      throw new SourceAddError(url, { message: `API returned no data for URL: ${url}` });
    }

    const source = parseSourceFromApiResponse(result);

    if (wait) {
      return this.waitUntilReady(notebookId, source.id, waitTimeoutSeconds);
    }

    return source;
  }

  async addText(
    notebookId: string,
    title: string,
    content: string,
    wait = false,
    waitTimeoutSeconds = 120,
  ): Promise<Source> {
    const params = [
      [[null, [title, content], null, null, null, null, null, null]],
      notebookId,
      [2],
      null,
      null,
    ];

    let result: unknown;
    try {
      result = await this.core.rpcCall(RPCMethod.ADD_SOURCE, params, `/notebook/${notebookId}`);
    } catch (error) {
      throw new SourceAddError(title, {
        cause: error,
        message: `Failed to add text source '${title}'`,
      });
    }

    if (result === null || result === undefined) {
      throw new SourceAddError(title, {
        message: `API returned no data for text source: ${title}`,
      });
    }

    const source = parseSourceFromApiResponse(result);

    if (wait) {
      return this.waitUntilReady(notebookId, source.id, waitTimeoutSeconds);
    }

    return source;
  }

  async addFile(
    notebookId: string,
    filePath: string,
    _mimeType?: string,
    wait = false,
    waitTimeoutSeconds = 120,
  ): Promise<Source> {
    const resolved = path.resolve(filePath);

    let fileStats;
    try {
      fileStats = await stat(resolved);
    } catch {
      throw new SourceAddError(filePath, { message: `File not found: ${resolved}` });
    }

    if (!fileStats.isFile()) {
      throw new ValidationError(`Not a regular file: ${resolved}`);
    }

    const filename = path.basename(resolved);
    const fileSize = fileStats.size;

    const sourceId = await this.registerFileSource(notebookId, filename);
    const uploadUrl = await this.startResumableUpload(notebookId, filename, fileSize, sourceId);
    await this.uploadFileStreaming(uploadUrl, resolved);

    const source: Source = {
      id: sourceId,
      title: filename,
      url: null,
      typeCode: null,
      createdAt: null,
      status: SourceStatus.PROCESSING,
    };

    if (wait) {
      return this.waitUntilReady(notebookId, source.id, waitTimeoutSeconds);
    }

    return source;
  }

  async addDrive(
    notebookId: string,
    fileId: string,
    title: string,
    mimeType = "application/vnd.google-apps.document",
    wait = false,
    waitTimeoutSeconds = 120,
  ): Promise<Source> {
    const sourceData = [
      [fileId, mimeType, 1, title],
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      1,
    ];

    const params = [
      [sourceData],
      notebookId,
      [2],
      [1, null, null, null, null, null, null, null, null, null, [1]],
    ];

    const result = await this.core.rpcCall(
      RPCMethod.ADD_SOURCE,
      params,
      `/notebook/${notebookId}`,
      true,
    );

    const source = parseSourceFromApiResponse(result);

    if (wait) {
      return this.waitUntilReady(notebookId, source.id, waitTimeoutSeconds);
    }

    return source;
  }

  async delete(notebookId: string, sourceId: string): Promise<boolean> {
    await this.core.rpcCall(
      RPCMethod.DELETE_SOURCE,
      [[[sourceId]]],
      `/notebook/${notebookId}`,
      true,
    );
    return true;
  }

  async rename(notebookId: string, sourceId: string, newTitle: string): Promise<Source> {
    const result = await this.core.rpcCall(
      RPCMethod.UPDATE_SOURCE,
      [null, [sourceId], [[[newTitle]]]],
      `/notebook/${notebookId}`,
      true,
    );

    if (result === null || result === undefined) {
      return {
        id: sourceId,
        title: newTitle,
        url: null,
        typeCode: null,
        createdAt: null,
        status: SourceStatus.READY,
      };
    }

    return parseSourceFromApiResponse(result);
  }

  async refresh(notebookId: string, sourceId: string): Promise<boolean> {
    await this.core.rpcCall(
      RPCMethod.REFRESH_SOURCE,
      [null, [sourceId], [2]],
      `/notebook/${notebookId}`,
      true,
    );
    return true;
  }

  async checkFreshness(notebookId: string, sourceId: string): Promise<boolean> {
    const result = await this.core.rpcCall(
      RPCMethod.CHECK_SOURCE_FRESHNESS,
      [null, [sourceId], [2]],
      `/notebook/${notebookId}`,
      true,
    );

    if (result === true) {
      return true;
    }
    if (result === false) {
      return false;
    }
    if (Array.isArray(result)) {
      if (result.length === 0) {
        return true;
      }
      const first = result[0];
      if (Array.isArray(first) && first[1] === true) {
        return true;
      }
    }

    return false;
  }

  async getGuide(
    notebookId: string,
    sourceId: string,
  ): Promise<{ summary: string; keywords: string[] }> {
    const result = await this.core.rpcCall(
      RPCMethod.GET_SOURCE_GUIDE,
      [[[[sourceId]]]],
      `/notebook/${notebookId}`,
      true,
    );

    let summary = "";
    let keywords: string[] = [];

    if (Array.isArray(result) && result.length > 0) {
      const outer = Array.isArray(result[0]) ? result[0] : [];
      const inner = Array.isArray(outer[0]) ? outer[0] : [];

      const summaryContainer = Array.isArray(inner[1]) ? inner[1] : [];
      if (typeof summaryContainer[0] === "string") {
        summary = summaryContainer[0];
      }

      const keywordContainer = Array.isArray(inner[2]) ? inner[2] : [];
      if (Array.isArray(keywordContainer[0])) {
        keywords = keywordContainer[0].filter((item): item is string => typeof item === "string");
      }
    }

    return { summary, keywords };
  }

  async getFulltext(notebookId: string, sourceId: string): Promise<SourceFulltext> {
    const result = await this.core.rpcCall(
      RPCMethod.GET_SOURCE,
      [[sourceId], [2], [2]],
      `/notebook/${notebookId}`,
      true,
    );

    if (!Array.isArray(result)) {
      throw new SourceNotFoundError(sourceId);
    }

    let title = "";
    let typeCode: number | null = null;
    let url: string | null = null;
    let content = "";

    const sourceInfo = Array.isArray(result[0]) ? result[0] : [];
    if (typeof sourceInfo[1] === "string") {
      title = sourceInfo[1];
    }

    const metadata = Array.isArray(sourceInfo[2]) ? sourceInfo[2] : [];
    if (typeof metadata[4] === "number") {
      typeCode = metadata[4];
    }

    const urlContainer = Array.isArray(metadata[7]) ? metadata[7] : [];
    if (typeof urlContainer[0] === "string") {
      url = urlContainer[0];
    }

    const contentWrapper = Array.isArray(result[3]) ? result[3] : [];
    const contentBlocks = Array.isArray(contentWrapper[0]) ? contentWrapper[0] : [];
    if (contentBlocks.length > 0) {
      content = extractAllText(contentBlocks).join("\n");
    }

    return {
      sourceId,
      title,
      content,
      typeCode,
      url,
      charCount: content.length,
    };
  }

  private async addYoutubeSource(notebookId: string, url: string): Promise<unknown> {
    const params = [
      [[null, null, null, null, null, null, null, [url], null, null, 1]],
      notebookId,
      [2],
      [1, null, null, null, null, null, null, null, null, null, [1]],
    ];

    return this.core.rpcCall(RPCMethod.ADD_SOURCE, params, `/notebook/${notebookId}`, true);
  }

  private async addUrlSource(notebookId: string, url: string): Promise<unknown> {
    const params = [[[null, null, [url], null, null, null, null, null]], notebookId, [2], null, null];

    return this.core.rpcCall(RPCMethod.ADD_SOURCE, params, `/notebook/${notebookId}`);
  }

  private async registerFileSource(notebookId: string, filename: string): Promise<string> {
    const params = [
      [[filename]],
      notebookId,
      [2],
      [1, null, null, null, null, null, null, null, null, null, [1]],
    ];

    const result = await this.core.rpcCall(
      RPCMethod.ADD_SOURCE_FILE,
      params,
      `/notebook/${notebookId}`,
      true,
    );

    const sourceId = extractFirstStringRecursively(result);
    if (!sourceId) {
      throw new SourceAddError(filename, {
        message: "Failed to get SOURCE_ID from registration response",
      });
    }

    return sourceId;
  }

  private async startResumableUpload(
    notebookId: string,
    filename: string,
    fileSize: number,
    sourceId: string,
  ): Promise<string> {
    const url = `${UPLOAD_URL}?authuser=0`;
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Accept: "*/*",
        "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
        Cookie: this.core.auth.cookieHeader,
        Origin: "https://notebooklm.google.com",
        Referer: "https://notebooklm.google.com/",
        "x-goog-authuser": "0",
        "x-goog-upload-command": "start",
        "x-goog-upload-header-content-length": String(fileSize),
        "x-goog-upload-protocol": "resumable",
      },
      body: JSON.stringify({
        PROJECT_ID: notebookId,
        SOURCE_NAME: filename,
        SOURCE_ID: sourceId,
      }),
    });

    if (!response.ok) {
      throw new SourceAddError(filename, {
        message: `Failed to start resumable upload: HTTP ${response.status}`,
      });
    }

    const uploadUrl = response.headers.get("x-goog-upload-url");
    if (!uploadUrl) {
      throw new SourceAddError(filename, {
        message: "Failed to get upload URL from response headers",
      });
    }

    return uploadUrl;
  }

  private async uploadFileStreaming(uploadUrl: string, filePath: string): Promise<void> {
    const fileStream = createReadStream(filePath, { highWaterMark: 65536 });

    const response = await fetch(uploadUrl, {
      method: "POST",
      headers: {
        Accept: "*/*",
        "Content-Type": "application/x-www-form-urlencoded;charset=utf-8",
        Cookie: this.core.auth.cookieHeader,
        Origin: "https://notebooklm.google.com",
        Referer: "https://notebooklm.google.com/",
        "x-goog-authuser": "0",
        "x-goog-upload-command": "upload, finalize",
        "x-goog-upload-offset": "0",
      },
      body: fileStream as unknown as BodyInit,
      // Node.js fetch requires duplex mode for streamed request bodies.
      duplex: "half",
    } as RequestInit);

    if (!response.ok) {
      throw new SourceAddError(filePath, {
        message: `File upload failed: HTTP ${response.status}`,
      });
    }
  }

  private extractYoutubeVideoId(url: string): string | null {
    try {
      const parsed = new URL(url.trim());
      const hostname = parsed.hostname.toLowerCase();

      const youtubeDomains = new Set([
        "youtube.com",
        "www.youtube.com",
        "m.youtube.com",
        "music.youtube.com",
        "youtu.be",
      ]);

      if (!youtubeDomains.has(hostname)) {
        return null;
      }

      const id = this.extractVideoIdFromParsedUrl(parsed, hostname);
      if (id && /^[a-zA-Z0-9_-]+$/.test(id)) {
        return id;
      }
      return null;
    } catch {
      return null;
    }
  }

  private extractVideoIdFromParsedUrl(parsed: URL, hostname: string): string | null {
    if (hostname === "youtu.be") {
      const pathPart = parsed.pathname.replace(/^\/+/, "");
      if (!pathPart) {
        return null;
      }
      return pathPart.split("/")[0]?.trim() ?? null;
    }

    const pathSegments = parsed.pathname.replace(/^\/+/, "").split("/");
    const pathPrefixes = new Set(["shorts", "embed", "live", "v"]);

    if (pathSegments.length >= 2 && pathPrefixes.has(pathSegments[0]?.toLowerCase() ?? "")) {
      return pathSegments[1]?.trim() ?? null;
    }

    const v = parsed.searchParams.get("v");
    if (v) {
      return v.trim();
    }

    return null;
  }
}
