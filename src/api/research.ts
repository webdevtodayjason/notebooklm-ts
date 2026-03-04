import { ClientCore } from "../core.js";
import { ValidationError } from "../errors.js";
import { RPCMethod } from "../rpc/types.js";
import {
  type ImportedResearchSource,
  type ResearchMode,
  type ResearchPollResult,
  type ResearchSource,
  type ResearchSourceType,
  type ResearchStartResult,
} from "../types.js";

const EMPTY_POLL_RESULT: ResearchPollResult = {
  taskId: null,
  status: "no_research",
  query: "",
  sources: [],
  summary: "",
};

function isResearchSourceType(value: string): value is ResearchSourceType {
  return value === "web" || value === "drive";
}

function isResearchMode(value: string): value is ResearchMode {
  return value === "fast" || value === "deep";
}

export class ResearchAPI {
  private core: ClientCore;

  constructor(core: ClientCore) {
    this.core = core;
  }

  async start(
    notebookId: string,
    query: string,
    source: ResearchSourceType = "web",
    mode: ResearchMode = "fast",
  ): Promise<ResearchStartResult | null> {
    const sourceLower = source.toLowerCase();
    const modeLower = mode.toLowerCase();

    if (!isResearchSourceType(sourceLower)) {
      throw new ValidationError(`Invalid source '${source}'. Use 'web' or 'drive'.`);
    }
    if (!isResearchMode(modeLower)) {
      throw new ValidationError(`Invalid mode '${mode}'. Use 'fast' or 'deep'.`);
    }
    if (modeLower === "deep" && sourceLower === "drive") {
      throw new ValidationError("Deep Research only supports Web sources.");
    }

    const sourceType = sourceLower === "web" ? 1 : 2;

    const params =
      modeLower === "fast"
        ? [[query, sourceType], null, 1, notebookId]
        : [null, [1], [query, sourceType], 5, notebookId];

    const rpcMethod =
      modeLower === "fast" ? RPCMethod.START_FAST_RESEARCH : RPCMethod.START_DEEP_RESEARCH;

    const result = await this.core.rpcCall(rpcMethod, params, `/notebook/${notebookId}`);
    if (!Array.isArray(result) || result.length === 0 || typeof result[0] !== "string") {
      return null;
    }

    return {
      taskId: result[0],
      reportId: typeof result[1] === "string" ? result[1] : null,
      notebookId,
      query,
      mode: modeLower,
    };
  }

  async poll(notebookId: string): Promise<ResearchPollResult> {
    const result = await this.core.rpcCall(
      RPCMethod.POLL_RESEARCH,
      [null, null, notebookId],
      `/notebook/${notebookId}`,
    );

    if (!Array.isArray(result) || result.length === 0) {
      return EMPTY_POLL_RESULT;
    }

    let taskRows = result;
    if (Array.isArray(result[0]) && Array.isArray(result[0][0])) {
      taskRows = result[0] as unknown[];
    }

    for (const taskData of taskRows) {
      if (!Array.isArray(taskData) || taskData.length < 2 || typeof taskData[0] !== "string") {
        continue;
      }

      const taskInfo = taskData[1];
      if (!Array.isArray(taskInfo)) {
        continue;
      }

      const queryInfo = taskInfo[1];
      const sourcesAndSummary = taskInfo[3];
      const statusCode = taskInfo[4];

      const queryText =
        Array.isArray(queryInfo) && typeof queryInfo[0] === "string" ? queryInfo[0] : "";

      let sourcesData: unknown[] = [];
      let summary = "";

      if (Array.isArray(sourcesAndSummary)) {
        if (Array.isArray(sourcesAndSummary[0])) {
          sourcesData = sourcesAndSummary[0];
        }
        if (typeof sourcesAndSummary[1] === "string") {
          summary = sourcesAndSummary[1];
        }
      }

      const parsedSources: ResearchSource[] = [];
      for (const sourceData of sourcesData) {
        if (!Array.isArray(sourceData) || sourceData.length < 2) {
          continue;
        }

        let title = "";
        let url = "";

        if (sourceData[0] === null && typeof sourceData[1] === "string") {
          title = sourceData[1];
        } else if (typeof sourceData[0] === "string" || sourceData.length >= 3) {
          url = typeof sourceData[0] === "string" ? sourceData[0] : "";
          title = typeof sourceData[1] === "string" ? sourceData[1] : "";
        }

        if (title || url) {
          parsedSources.push({ url, title });
        }
      }

      return {
        taskId: taskData[0],
        status: statusCode === 2 ? "completed" : "in_progress",
        query: queryText,
        sources: parsedSources,
        summary,
      };
    }

    return EMPTY_POLL_RESULT;
  }

  async importSources(
    notebookId: string,
    taskId: string,
    sources: Array<{ url: string; title?: string }>,
  ): Promise<ImportedResearchSource[]> {
    if (sources.length === 0) {
      return [];
    }

    const validSources = sources.filter((source) => Boolean(source.url));
    if (validSources.length === 0) {
      return [];
    }

    const sourceArray = validSources.map((source) => [
      null,
      null,
      [source.url, source.title ?? "Untitled"],
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      2,
    ]);

    const result = await this.core.rpcCall(
      RPCMethod.IMPORT_RESEARCH,
      [null, [1], taskId, notebookId, sourceArray],
      `/notebook/${notebookId}`,
    );

    const imported: ImportedResearchSource[] = [];
    if (!Array.isArray(result)) {
      return imported;
    }

    let rows = result;
    if (Array.isArray(result[0]) && Array.isArray(result[0][0])) {
      rows = result[0] as unknown[];
    }

    for (const row of rows) {
      if (!Array.isArray(row) || row.length < 2 || !Array.isArray(row[0])) {
        continue;
      }

      const sourceId = typeof row[0][0] === "string" ? row[0][0] : null;
      if (!sourceId) {
        continue;
      }

      imported.push({
        id: sourceId,
        title: typeof row[1] === "string" ? row[1] : "",
      });
    }

    return imported;
  }
}
