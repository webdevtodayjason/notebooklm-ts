import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { NotesAPI } from "./notes.js";
import { ClientCore } from "../core.js";
import {
  ArtifactDownloadError,
  ArtifactNotFoundError,
  ArtifactNotReadyError,
  ArtifactParseError,
  RPCError,
  ValidationError,
} from "../errors.js";
import {
  ArtifactStatus,
  ArtifactTypeCode,
  AudioFormat,
  AudioLength,
  ExportType,
  InfographicDetail,
  InfographicOrientation,
  QuizDifficulty,
  QuizQuantity,
  ReportFormat,
  RPCMethod,
  SlideDeckFormat,
  SlideDeckLength,
  VideoFormat,
  VideoStyle,
  artifactStatusToString,
} from "../rpc/types.js";
import {
  Artifact,
  ArtifactType,
  GenerationStatus,
  MindMapGenerationResult,
  ReportSuggestion,
  isGenerationComplete,
  isGenerationFailed,
  parseArtifactFromApiResponse,
  parseMindMapArtifactFromNoteEntry,
  parseReportSuggestionFromApiEntry,
} from "../types.js";

const MEDIA_ARTIFACT_TYPES = new Set<number>([
  ArtifactTypeCode.AUDIO,
  ArtifactTypeCode.VIDEO,
  ArtifactTypeCode.INFOGRAPHIC,
  ArtifactTypeCode.SLIDE_DECK,
]);

const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);

function decodeHtmlEntities(input: string): string {
  const decoded = input
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;/g, "'");

  return decoded
    .replace(/&#(\d+);/g, (_m, code) => String.fromCodePoint(Number.parseInt(code, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, code) =>
      String.fromCodePoint(Number.parseInt(code, 16)),
    );
}

function extractAppData(htmlContent: string): Record<string, unknown> {
  const match = htmlContent.match(/data-app-data="([^"]+)"/);
  if (!match) {
    throw new ArtifactParseError("quiz/flashcards", {
      details: "No data-app-data attribute found in HTML",
    });
  }

  const decodedJson = decodeHtmlEntities(match[1]);
  const parsed = JSON.parse(decodedJson) as unknown;
  if (!parsed || typeof parsed !== "object") {
    throw new ArtifactParseError("quiz/flashcards", {
      details: "Interactive artifact data was not a JSON object",
    });
  }

  return parsed as Record<string, unknown>;
}

function formatQuizMarkdown(title: string, questions: Record<string, unknown>[]): string {
  const lines: string[] = ["# " + title, ""];

  questions.forEach((q, idx) => {
    lines.push(`## Question ${idx + 1}`);
    lines.push(typeof q.question === "string" ? q.question : "");
    lines.push("");

    const options = Array.isArray(q.answerOptions)
      ? (q.answerOptions as Record<string, unknown>[])
      : [];

    for (const option of options) {
      const marker = option.isCorrect === true ? "[x]" : "[ ]";
      const text = typeof option.text === "string" ? option.text : "";
      lines.push(`- ${marker} ${text}`);
    }

    if (typeof q.hint === "string" && q.hint.trim()) {
      lines.push("");
      lines.push(`**Hint:** ${q.hint}`);
    }

    lines.push("");
  });

  return lines.join("\n");
}

function formatFlashcardsMarkdown(title: string, cards: Record<string, unknown>[]): string {
  const lines: string[] = ["# " + title, ""];

  cards.forEach((card, idx) => {
    const front = typeof card.f === "string" ? card.f : "";
    const back = typeof card.b === "string" ? card.b : "";

    lines.push(`## Card ${idx + 1}`);
    lines.push("");
    lines.push(`**Q:** ${front}`);
    lines.push("");
    lines.push(`**A:** ${back}`);
    lines.push("");
    lines.push("---");
    lines.push("");
  });

  return lines.join("\n");
}

function extractCellText(cell: unknown): string {
  if (typeof cell === "string") {
    return cell;
  }
  if (typeof cell === "number") {
    return "";
  }
  if (Array.isArray(cell)) {
    return cell.map((item) => extractCellText(item)).join("");
  }
  return "";
}

function parseDataTable(rawData: unknown): { headers: string[]; rows: string[][] } {
  try {
    const root = rawData as unknown[];
    const rowsArray = (((((root[0] as unknown[])[0] as unknown[])[0] as unknown[])[0] as unknown[])[4] as unknown[])[2] as unknown[];

    if (!Array.isArray(rowsArray) || rowsArray.length === 0) {
      throw new ArtifactParseError("data_table", { details: "Empty data table" });
    }

    const headers: string[] = [];
    const rows: string[][] = [];

    rowsArray.forEach((rowSection, idx) => {
      if (!Array.isArray(rowSection) || rowSection.length < 3 || !Array.isArray(rowSection[2])) {
        return;
      }

      const rowValues = (rowSection[2] as unknown[]).map((cell) => extractCellText(cell));
      if (idx === 0) {
        headers.push(...rowValues);
      } else {
        rows.push(rowValues);
      }
    });

    if (headers.length === 0) {
      throw new ArtifactParseError("data_table", {
        details: "Failed to extract headers from data table",
      });
    }

    return { headers, rows };
  } catch (error) {
    if (error instanceof ArtifactParseError) {
      throw error;
    }
    throw new ArtifactParseError("data_table", {
      details: `Failed to parse data table structure: ${(error as Error).message}`,
      cause: error,
    });
  }
}

function encodeCsvCell(value: string): string {
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function toCsv(headers: string[], rows: string[][]): string {
  const lines: string[] = [];
  lines.push(headers.map((h) => encodeCsvCell(h)).join(","));
  rows.forEach((row) => {
    lines.push(row.map((v) => encodeCsvCell(v)).join(","));
  });
  return lines.join("\n");
}

export class ArtifactsAPI {
  private core: ClientCore;
  private notes: NotesAPI;

  constructor(core: ClientCore, notesApi?: NotesAPI) {
    this.core = core;
    this.notes = notesApi ?? new NotesAPI(core);
  }

  async list(notebookId: string, artifactType: ArtifactType | null = null): Promise<Artifact[]> {
    const artifactsData = await this.listRaw(notebookId);

    const artifacts: Artifact[] = [];
    for (const raw of artifactsData) {
      const artifact = parseArtifactFromApiResponse(raw);
      if (!artifactType || artifact.kind === artifactType) {
        artifacts.push(artifact);
      }
    }

    if (!artifactType || artifactType === ArtifactType.MIND_MAP) {
      try {
        const mindMaps = await this.notes.listMindMaps(notebookId);
        for (const mindMapEntry of mindMaps) {
          const mindMapArtifact = parseMindMapArtifactFromNoteEntry(mindMapEntry);
          if (mindMapArtifact && (!artifactType || mindMapArtifact.kind === artifactType)) {
            artifacts.push(mindMapArtifact);
          }
        }
      } catch {
        // Keep studio artifacts available even if mind map endpoint parsing fails.
      }
    }

    return artifacts;
  }

  async get(notebookId: string, artifactId: string): Promise<Artifact | null> {
    const artifacts = await this.list(notebookId);
    return artifacts.find((artifact) => artifact.id === artifactId) ?? null;
  }

  async listAudio(notebookId: string): Promise<Artifact[]> {
    return this.list(notebookId, ArtifactType.AUDIO);
  }

  async listVideo(notebookId: string): Promise<Artifact[]> {
    return this.list(notebookId, ArtifactType.VIDEO);
  }

  async listReports(notebookId: string): Promise<Artifact[]> {
    return this.list(notebookId, ArtifactType.REPORT);
  }

  async listQuizzes(notebookId: string): Promise<Artifact[]> {
    return this.list(notebookId, ArtifactType.QUIZ);
  }

  async listFlashcards(notebookId: string): Promise<Artifact[]> {
    return this.list(notebookId, ArtifactType.FLASHCARDS);
  }

  async listInfographics(notebookId: string): Promise<Artifact[]> {
    return this.list(notebookId, ArtifactType.INFOGRAPHIC);
  }

  async listSlideDecks(notebookId: string): Promise<Artifact[]> {
    return this.list(notebookId, ArtifactType.SLIDE_DECK);
  }

  async listDataTables(notebookId: string): Promise<Artifact[]> {
    return this.list(notebookId, ArtifactType.DATA_TABLE);
  }

  async listMindMaps(notebookId: string): Promise<Artifact[]> {
    return this.list(notebookId, ArtifactType.MIND_MAP);
  }

  async generateAudio(
    notebookId: string,
    options: {
      sourceIds?: string[];
      language?: string;
      instructions?: string | null;
      audioFormat?: AudioFormat | null;
      audioLength?: AudioLength | null;
    } = {},
  ): Promise<GenerationStatus> {
    const sourceIds = options.sourceIds ?? (await this.core.getSourceIds(notebookId));
    const language = options.language ?? "en";

    const sourceIdsTriple = sourceIds.length > 0 ? sourceIds.map((sid) => [[sid]]) : [];
    const sourceIdsDouble = sourceIds.length > 0 ? sourceIds.map((sid) => [sid]) : [];

    const params = [
      [2],
      notebookId,
      [
        null,
        null,
        ArtifactTypeCode.AUDIO,
        sourceIdsTriple,
        null,
        null,
        [
          null,
          [
            options.instructions ?? null,
            options.audioLength ?? null,
            null,
            sourceIdsDouble,
            language,
            null,
            options.audioFormat ?? null,
          ],
        ],
      ],
    ];

    return this.callGenerate(notebookId, params);
  }

  async generateVideo(
    notebookId: string,
    options: {
      sourceIds?: string[];
      language?: string;
      instructions?: string | null;
      videoFormat?: VideoFormat | null;
      videoStyle?: VideoStyle | null;
    } = {},
  ): Promise<GenerationStatus> {
    const sourceIds = options.sourceIds ?? (await this.core.getSourceIds(notebookId));
    const language = options.language ?? "en";

    const sourceIdsTriple = sourceIds.length > 0 ? sourceIds.map((sid) => [[sid]]) : [];
    const sourceIdsDouble = sourceIds.length > 0 ? sourceIds.map((sid) => [sid]) : [];

    const params = [
      [2],
      notebookId,
      [
        null,
        null,
        ArtifactTypeCode.VIDEO,
        sourceIdsTriple,
        null,
        null,
        null,
        null,
        [
          null,
          null,
          [
            sourceIdsDouble,
            language,
            options.instructions ?? null,
            null,
            options.videoFormat ?? null,
            options.videoStyle ?? null,
          ],
        ],
      ],
    ];

    return this.callGenerate(notebookId, params);
  }

  async generateReport(
    notebookId: string,
    options: {
      reportFormat?: ReportFormat;
      sourceIds?: string[];
      language?: string;
      customPrompt?: string | null;
      extraInstructions?: string | null;
    } = {},
  ): Promise<GenerationStatus> {
    const sourceIds = options.sourceIds ?? (await this.core.getSourceIds(notebookId));
    const language = options.language ?? "en";
    const reportFormat = options.reportFormat ?? ReportFormat.BRIEFING_DOC;

    const formatConfigs: Record<ReportFormat, { title: string; description: string; prompt: string }> = {
      [ReportFormat.BRIEFING_DOC]: {
        title: "Briefing Doc",
        description: "Key insights and important quotes",
        prompt:
          "Create a comprehensive briefing document that includes an Executive Summary, detailed analysis of key themes, important quotes with context, and actionable insights.",
      },
      [ReportFormat.STUDY_GUIDE]: {
        title: "Study Guide",
        description: "Short-answer quiz, essay questions, glossary",
        prompt:
          "Create a comprehensive study guide that includes key concepts, short-answer practice questions, essay prompts for deeper exploration, and a glossary of important terms.",
      },
      [ReportFormat.BLOG_POST]: {
        title: "Blog Post",
        description: "Insightful takeaways in readable article format",
        prompt:
          "Write an engaging blog post that presents the key insights in an accessible, reader-friendly format. Include an attention-grabbing introduction, well-organized sections, and a compelling conclusion with takeaways.",
      },
      [ReportFormat.CUSTOM]: {
        title: "Custom Report",
        description: "Custom format",
        prompt: options.customPrompt || "Create a report based on the provided sources.",
      },
    };

    const config = { ...formatConfigs[reportFormat] };
    if (options.extraInstructions && reportFormat !== ReportFormat.CUSTOM) {
      config.prompt = `${config.prompt}\n\n${options.extraInstructions}`;
    }

    const sourceIdsTriple = sourceIds.length > 0 ? sourceIds.map((sid) => [[sid]]) : [];
    const sourceIdsDouble = sourceIds.length > 0 ? sourceIds.map((sid) => [sid]) : [];

    const params = [
      [2],
      notebookId,
      [
        null,
        null,
        ArtifactTypeCode.REPORT,
        sourceIdsTriple,
        null,
        null,
        null,
        [
          null,
          [
            config.title,
            config.description,
            null,
            sourceIdsDouble,
            language,
            config.prompt,
            null,
            true,
          ],
        ],
      ],
    ];

    return this.callGenerate(notebookId, params);
  }

  async generateStudyGuide(
    notebookId: string,
    options: {
      sourceIds?: string[];
      language?: string;
      extraInstructions?: string | null;
    } = {},
  ): Promise<GenerationStatus> {
    return this.generateReport(notebookId, {
      reportFormat: ReportFormat.STUDY_GUIDE,
      sourceIds: options.sourceIds,
      language: options.language,
      extraInstructions: options.extraInstructions,
    });
  }

  async generateQuiz(
    notebookId: string,
    options: {
      sourceIds?: string[];
      instructions?: string | null;
      quantity?: QuizQuantity | null;
      difficulty?: QuizDifficulty | null;
    } = {},
  ): Promise<GenerationStatus> {
    const sourceIds = options.sourceIds ?? (await this.core.getSourceIds(notebookId));
    const sourceIdsTriple = sourceIds.length > 0 ? sourceIds.map((sid) => [[sid]]) : [];

    const params = [
      [2],
      notebookId,
      [
        null,
        null,
        ArtifactTypeCode.QUIZ_FLASHCARD,
        sourceIdsTriple,
        null,
        null,
        null,
        null,
        null,
        [
          null,
          [
            2,
            null,
            options.instructions ?? null,
            null,
            null,
            null,
            null,
            [options.quantity ?? null, options.difficulty ?? null],
          ],
        ],
      ],
    ];

    return this.callGenerate(notebookId, params);
  }

  async generateFlashcards(
    notebookId: string,
    options: {
      sourceIds?: string[];
      instructions?: string | null;
      quantity?: QuizQuantity | null;
      difficulty?: QuizDifficulty | null;
    } = {},
  ): Promise<GenerationStatus> {
    const sourceIds = options.sourceIds ?? (await this.core.getSourceIds(notebookId));
    const sourceIdsTriple = sourceIds.length > 0 ? sourceIds.map((sid) => [[sid]]) : [];

    const params = [
      [2],
      notebookId,
      [
        null,
        null,
        ArtifactTypeCode.QUIZ_FLASHCARD,
        sourceIdsTriple,
        null,
        null,
        null,
        null,
        null,
        [
          null,
          [
            1,
            null,
            options.instructions ?? null,
            null,
            null,
            null,
            [options.difficulty ?? null, options.quantity ?? null],
          ],
        ],
      ],
    ];

    return this.callGenerate(notebookId, params);
  }

  async generateInfographic(
    notebookId: string,
    options: {
      sourceIds?: string[];
      language?: string;
      instructions?: string | null;
      orientation?: InfographicOrientation | null;
      detailLevel?: InfographicDetail | null;
    } = {},
  ): Promise<GenerationStatus> {
    const sourceIds = options.sourceIds ?? (await this.core.getSourceIds(notebookId));
    const language = options.language ?? "en";
    const sourceIdsTriple = sourceIds.length > 0 ? sourceIds.map((sid) => [[sid]]) : [];

    const params = [
      [2],
      notebookId,
      [
        null,
        null,
        ArtifactTypeCode.INFOGRAPHIC,
        sourceIdsTriple,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        [[
          options.instructions ?? null,
          language,
          null,
          options.orientation ?? null,
          options.detailLevel ?? null,
        ]],
      ],
    ];

    return this.callGenerate(notebookId, params);
  }

  async generateSlideDeck(
    notebookId: string,
    options: {
      sourceIds?: string[];
      language?: string;
      instructions?: string | null;
      slideFormat?: SlideDeckFormat | null;
      slideLength?: SlideDeckLength | null;
    } = {},
  ): Promise<GenerationStatus> {
    const sourceIds = options.sourceIds ?? (await this.core.getSourceIds(notebookId));
    const language = options.language ?? "en";
    const sourceIdsTriple = sourceIds.length > 0 ? sourceIds.map((sid) => [[sid]]) : [];

    const params = [
      [2],
      notebookId,
      [
        null,
        null,
        ArtifactTypeCode.SLIDE_DECK,
        sourceIdsTriple,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        [[
          options.instructions ?? null,
          language,
          options.slideFormat ?? null,
          options.slideLength ?? null,
        ]],
      ],
    ];

    return this.callGenerate(notebookId, params);
  }

  async reviseSlide(
    notebookId: string,
    artifactId: string,
    slideIndex: number,
    prompt: string,
  ): Promise<GenerationStatus> {
    if (slideIndex < 0) {
      throw new ValidationError(`slideIndex must be >= 0, got ${slideIndex}`);
    }

    const params = [[2], artifactId, [[[slideIndex, prompt]]]];

    try {
      const result = await this.core.rpcCall(
        RPCMethod.REVISE_SLIDE,
        params,
        `/notebook/${notebookId}`,
        true,
      );
      return this.parseGenerationResult(result);
    } catch (error) {
      if (error instanceof RPCError && error.rpcCode === "USER_DISPLAYABLE_ERROR") {
        return {
          taskId: "",
          status: "failed",
          url: null,
          error: String(error.message),
          errorCode: String(error.rpcCode),
          metadata: null,
        };
      }
      throw error;
    }
  }

  async generateDataTable(
    notebookId: string,
    options: {
      sourceIds?: string[];
      language?: string;
      instructions?: string | null;
    } = {},
  ): Promise<GenerationStatus> {
    const sourceIds = options.sourceIds ?? (await this.core.getSourceIds(notebookId));
    const language = options.language ?? "en";
    const sourceIdsTriple = sourceIds.length > 0 ? sourceIds.map((sid) => [[sid]]) : [];

    const params = [
      [2],
      notebookId,
      [
        null,
        null,
        ArtifactTypeCode.DATA_TABLE,
        sourceIdsTriple,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        [null, [options.instructions ?? null, language]],
      ],
    ];

    return this.callGenerate(notebookId, params);
  }

  async generateMindMap(
    notebookId: string,
    sourceIds?: string[],
  ): Promise<MindMapGenerationResult> {
    const selectedSourceIds = sourceIds ?? (await this.core.getSourceIds(notebookId));
    const sourceIdsNested =
      selectedSourceIds.length > 0 ? selectedSourceIds.map((sid) => [[sid]]) : [];

    const params = [
      sourceIdsNested,
      null,
      null,
      null,
      null,
      ["interactive_mindmap", [["[CONTEXT]", ""]], ""],
      null,
      [2, null, [1]],
    ];

    const result = await this.core.rpcCall(
      RPCMethod.GENERATE_MIND_MAP,
      params,
      `/notebook/${notebookId}`,
      true,
    );

    if (Array.isArray(result) && Array.isArray(result[0]) && result[0].length > 0) {
      const generated = result[0][0];

      let mindMap: unknown;
      let mindMapJson: string;

      if (typeof generated === "string") {
        try {
          mindMap = JSON.parse(generated);
          mindMapJson = generated;
        } catch {
          mindMap = generated;
          mindMapJson = String(generated);
        }
      } else {
        mindMap = generated;
        mindMapJson = JSON.stringify(generated);
      }

      let title = "Mind Map";
      if (
        mindMap &&
        typeof mindMap === "object" &&
        !Array.isArray(mindMap) &&
        typeof (mindMap as Record<string, unknown>).name === "string"
      ) {
        title = (mindMap as Record<string, unknown>).name as string;
      }

      const note = await this.notes.create(notebookId, title, mindMapJson);
      return {
        mindMap,
        noteId: note.id || null,
      };
    }

    return {
      mindMap: null,
      noteId: null,
    };
  }

  async delete(notebookId: string, artifactId: string): Promise<boolean> {
    await this.core.rpcCall(
      RPCMethod.DELETE_ARTIFACT,
      [[2], artifactId],
      `/notebook/${notebookId}`,
      true,
    );
    return true;
  }

  async rename(notebookId: string, artifactId: string, newTitle: string): Promise<void> {
    await this.core.rpcCall(
      RPCMethod.RENAME_ARTIFACT,
      [[artifactId, newTitle], [["title"]]],
      `/notebook/${notebookId}`,
      true,
    );
  }

  async pollStatus(notebookId: string, taskId: string): Promise<GenerationStatus> {
    const artifactsData = await this.listRaw(notebookId);

    for (const art of artifactsData) {
      if (!Array.isArray(art) || art[0] !== taskId) {
        continue;
      }

      let statusCode = typeof art[4] === "number" ? art[4] : 0;
      const artifactType = typeof art[2] === "number" ? art[2] : 0;

      if (statusCode === ArtifactStatus.COMPLETED && !this.isMediaReady(art, artifactType)) {
        statusCode = ArtifactStatus.PROCESSING;
      }

      return {
        taskId,
        status: artifactStatusToString(statusCode),
        url: null,
        error: null,
        errorCode: null,
        metadata: null,
      };
    }

    return {
      taskId,
      status: "pending",
      url: null,
      error: null,
      errorCode: null,
      metadata: null,
    };
  }

  async waitForCompletion(
    notebookId: string,
    taskId: string,
    options: {
      initialIntervalSeconds?: number;
      maxIntervalSeconds?: number;
      timeoutSeconds?: number;
      pollIntervalSeconds?: number | null;
    } = {},
  ): Promise<GenerationStatus> {
    let initialInterval = options.initialIntervalSeconds ?? 2;
    const maxInterval = options.maxIntervalSeconds ?? 10;
    const timeout = options.timeoutSeconds ?? 300;

    if (options.pollIntervalSeconds !== null && options.pollIntervalSeconds !== undefined) {
      initialInterval = options.pollIntervalSeconds;
    }

    const start = Date.now();
    let currentInterval = initialInterval;

    while (true) {
      const status = await this.pollStatus(notebookId, taskId);
      if (isGenerationComplete(status) || isGenerationFailed(status)) {
        return status;
      }

      const elapsedSeconds = (Date.now() - start) / 1000;
      if (elapsedSeconds > timeout) {
        throw new Error(`Task ${taskId} timed out after ${timeout}s`);
      }

      const remaining = timeout - elapsedSeconds;
      const sleepSeconds = Math.min(currentInterval, remaining);
      if (sleepSeconds > 0) {
        await new Promise((resolve) => setTimeout(resolve, sleepSeconds * 1000));
      }

      currentInterval = Math.min(currentInterval * 2, maxInterval);
    }
  }

  async downloadAudio(notebookId: string, outputPath: string, artifactId?: string): Promise<string> {
    const artifactsData = await this.listRaw(notebookId);
    const candidates = artifactsData.filter(
      (a) => Array.isArray(a) && a[2] === ArtifactTypeCode.AUDIO && a[4] === ArtifactStatus.COMPLETED,
    );

    const art = this.selectArtifact(candidates, artifactId, "audio");

    try {
      const metadata = art[6] as unknown[];
      if (!Array.isArray(metadata) || !Array.isArray(metadata[5])) {
        throw new ArtifactParseError("audio", { details: "Invalid audio metadata structure" });
      }

      const mediaList = metadata[5] as unknown[];
      if (mediaList.length === 0) {
        throw new ArtifactParseError("audio", { details: "No media URLs found" });
      }

      let url: string | null = null;
      for (const item of mediaList) {
        if (Array.isArray(item) && typeof item[0] === "string" && item[2] === "audio/mp4") {
          url = item[0];
          break;
        }
      }

      if (!url && Array.isArray(mediaList[0]) && typeof mediaList[0][0] === "string") {
        url = mediaList[0][0];
      }

      if (!url) {
        throw new ArtifactDownloadError("audio", { details: "Could not extract download URL" });
      }

      return this.downloadUrl(url, outputPath);
    } catch (error) {
      if (
        error instanceof ArtifactParseError ||
        error instanceof ArtifactDownloadError ||
        error instanceof ArtifactNotReadyError
      ) {
        throw error;
      }
      throw new ArtifactParseError("audio", {
        details: `Failed to parse audio artifact structure: ${(error as Error).message}`,
        cause: error,
      });
    }
  }

  async downloadVideo(notebookId: string, outputPath: string, artifactId?: string): Promise<string> {
    const artifactsData = await this.listRaw(notebookId);
    const candidates = artifactsData.filter(
      (a) => Array.isArray(a) && a[2] === ArtifactTypeCode.VIDEO && a[4] === ArtifactStatus.COMPLETED,
    );

    const art = this.selectArtifact(candidates, artifactId, "video_overview");

    try {
      if (!Array.isArray(art[8])) {
        throw new ArtifactParseError("video", { details: "Invalid video metadata structure" });
      }

      let mediaList: unknown[] | null = null;
      for (const item of art[8] as unknown[]) {
        if (
          Array.isArray(item) &&
          Array.isArray(item[0]) &&
          typeof item[0][0] === "string" &&
          item[0][0].startsWith("http")
        ) {
          mediaList = item;
          break;
        }
      }

      if (!mediaList) {
        throw new ArtifactParseError("video", { details: "No media URLs found" });
      }

      let url: string | null = null;
      for (const item of mediaList) {
        if (Array.isArray(item) && typeof item[0] === "string" && item[2] === "video/mp4") {
          url = item[0];
          if (item[1] === 4) {
            break;
          }
        }
      }

      if (!url && Array.isArray(mediaList[0]) && typeof mediaList[0][0] === "string") {
        url = mediaList[0][0];
      }

      if (!url) {
        throw new ArtifactDownloadError("video", { details: "Could not extract download URL" });
      }

      return this.downloadUrl(url, outputPath);
    } catch (error) {
      if (
        error instanceof ArtifactParseError ||
        error instanceof ArtifactDownloadError ||
        error instanceof ArtifactNotReadyError
      ) {
        throw error;
      }
      throw new ArtifactParseError("video", {
        details: `Failed to parse video artifact structure: ${(error as Error).message}`,
        cause: error,
      });
    }
  }

  async downloadInfographic(
    notebookId: string,
    outputPath: string,
    artifactId?: string,
  ): Promise<string> {
    const artifactsData = await this.listRaw(notebookId);
    const candidates = artifactsData.filter(
      (a) =>
        Array.isArray(a) &&
        a[2] === ArtifactTypeCode.INFOGRAPHIC &&
        a[4] === ArtifactStatus.COMPLETED,
    );

    const art = this.selectArtifact(candidates, artifactId, "infographic");

    const url = this.findInfographicUrl(art);
    if (!url) {
      throw new ArtifactParseError("infographic", { details: "Could not find infographic URL" });
    }

    return this.downloadUrl(url, outputPath);
  }

  async downloadSlideDeck(
    notebookId: string,
    outputPath: string,
    artifactId?: string,
    outputFormat: "pdf" | "pptx" = "pdf",
  ): Promise<string> {
    if (outputFormat !== "pdf" && outputFormat !== "pptx") {
      throw new ValidationError(`Invalid format '${outputFormat}'. Must be 'pdf' or 'pptx'.`);
    }

    const artifactsData = await this.listRaw(notebookId);
    const candidates = artifactsData.filter(
      (a) =>
        Array.isArray(a) &&
        a[2] === ArtifactTypeCode.SLIDE_DECK &&
        a[4] === ArtifactStatus.COMPLETED,
    );

    const art = this.selectArtifact(candidates, artifactId, "slide_deck");

    if (!Array.isArray(art[16])) {
      throw new ArtifactParseError("slide_deck", { details: "Invalid slide deck structure" });
    }

    const metadata = art[16] as unknown[];
    const url = outputFormat === "pptx" ? metadata[4] : metadata[3];

    if (!this.isValidMediaUrl(url)) {
      throw new ArtifactDownloadError("slide_deck", {
        details: `Could not find ${outputFormat.toUpperCase()} download URL`,
      });
    }

    return this.downloadUrl(url as string, outputPath);
  }

  async downloadReport(notebookId: string, outputPath: string, artifactId?: string): Promise<string> {
    const artifactsData = await this.listRaw(notebookId);
    const candidates = artifactsData.filter(
      (a) =>
        Array.isArray(a) &&
        a[2] === ArtifactTypeCode.REPORT &&
        a[4] === ArtifactStatus.COMPLETED &&
        (a as unknown[]).length > 7,
    );

    const art = this.selectArtifact(candidates, artifactId, "report");

    try {
      const contentWrapper = art[7];
      const markdown =
        Array.isArray(contentWrapper) && typeof contentWrapper[0] === "string"
          ? contentWrapper[0]
          : typeof contentWrapper === "string"
            ? contentWrapper
            : null;

      if (!markdown) {
        throw new ArtifactParseError("report", { details: "Invalid report content structure" });
      }

      await this.writeTextFile(outputPath, markdown);
      return outputPath;
    } catch (error) {
      if (error instanceof ArtifactParseError || error instanceof ArtifactNotReadyError) {
        throw error;
      }
      throw new ArtifactParseError("report", {
        details: `Failed to parse report structure: ${(error as Error).message}`,
        cause: error,
      });
    }
  }

  async downloadMindMap(notebookId: string, outputPath: string, artifactId?: string): Promise<string> {
    const mindMaps = await this.notes.listMindMaps(notebookId);
    if (mindMaps.length === 0) {
      throw new ArtifactNotReadyError("mind_map");
    }

    const mindMap =
      artifactId !== undefined
        ? mindMaps.find((entry) => entry[0] === artifactId)
        : mindMaps[0];

    if (!mindMap) {
      throw new ArtifactNotFoundError(artifactId ?? "", "mind_map");
    }

    try {
      if (!Array.isArray(mindMap[1]) || typeof mindMap[1][1] !== "string") {
        throw new ArtifactParseError("mind_map_content", { details: "Invalid structure" });
      }

      const jsonData = JSON.parse(mindMap[1][1]);
      await this.writeTextFile(outputPath, `${JSON.stringify(jsonData, null, 2)}\n`);
      return outputPath;
    } catch (error) {
      if (error instanceof ArtifactParseError) {
        throw error;
      }

      throw new ArtifactParseError("mind_map", {
        details: `Failed to parse structure: ${(error as Error).message}`,
        cause: error,
      });
    }
  }

  async downloadDataTable(
    notebookId: string,
    outputPath: string,
    artifactId?: string,
  ): Promise<string> {
    const artifactsData = await this.listRaw(notebookId);
    const candidates = artifactsData.filter(
      (a) =>
        Array.isArray(a) &&
        a[2] === ArtifactTypeCode.DATA_TABLE &&
        a[4] === ArtifactStatus.COMPLETED &&
        (a as unknown[]).length > 18,
    );

    const art = this.selectArtifact(candidates, artifactId, "data table");

    try {
      const parsed = parseDataTable(art[18]);
      const csv = toCsv(parsed.headers, parsed.rows);
      await this.writeTextFile(outputPath, `\uFEFF${csv}`);
      return outputPath;
    } catch (error) {
      if (error instanceof ArtifactParseError || error instanceof ArtifactNotReadyError) {
        throw error;
      }
      throw new ArtifactParseError("data_table", {
        details: `Failed to parse data table structure: ${(error as Error).message}`,
        cause: error,
      });
    }
  }

  async downloadQuiz(
    notebookId: string,
    outputPath: string,
    artifactId?: string,
    outputFormat: "json" | "markdown" | "html" = "json",
  ): Promise<string> {
    return this.downloadInteractiveArtifact(
      notebookId,
      outputPath,
      artifactId,
      outputFormat,
      "quiz",
    );
  }

  async downloadFlashcards(
    notebookId: string,
    outputPath: string,
    artifactId?: string,
    outputFormat: "json" | "markdown" | "html" = "json",
  ): Promise<string> {
    return this.downloadInteractiveArtifact(
      notebookId,
      outputPath,
      artifactId,
      outputFormat,
      "flashcards",
    );
  }

  async exportReport(
    notebookId: string,
    artifactId: string,
    title = "Export",
    exportType: ExportType = ExportType.DOCS,
  ): Promise<unknown> {
    const params = [null, artifactId, null, title, exportType];
    return this.core.rpcCall(RPCMethod.EXPORT_ARTIFACT, params, `/notebook/${notebookId}`, true);
  }

  async exportDataTable(
    notebookId: string,
    artifactId: string,
    title = "Export",
  ): Promise<unknown> {
    const params = [null, artifactId, null, title, ExportType.SHEETS];
    return this.core.rpcCall(RPCMethod.EXPORT_ARTIFACT, params, `/notebook/${notebookId}`, true);
  }

  async exportArtifact(
    notebookId: string,
    options: {
      artifactId?: string | null;
      content?: string | null;
      title?: string;
      exportType?: ExportType;
    } = {},
  ): Promise<unknown> {
    const params = [
      null,
      options.artifactId ?? null,
      options.content ?? null,
      options.title ?? "Export",
      options.exportType ?? ExportType.DOCS,
    ];

    return this.core.rpcCall(RPCMethod.EXPORT_ARTIFACT, params, `/notebook/${notebookId}`, true);
  }

  async suggestReports(notebookId: string): Promise<ReportSuggestion[]> {
    const result = await this.core.rpcCall(
      RPCMethod.GET_SUGGESTED_REPORTS,
      [[2], notebookId],
      `/notebook/${notebookId}`,
      true,
    );

    const suggestions: ReportSuggestion[] = [];

    if (Array.isArray(result) && result.length > 0) {
      const items = Array.isArray(result[0]) ? result[0] : result;
      for (const item of items) {
        const parsed = parseReportSuggestionFromApiEntry(item);
        if (parsed) {
          suggestions.push(parsed);
        }
      }
    }

    return suggestions;
  }

  private async callGenerate(notebookId: string, params: unknown[]): Promise<GenerationStatus> {
    try {
      const result = await this.core.rpcCall(
        RPCMethod.CREATE_ARTIFACT,
        params,
        `/notebook/${notebookId}`,
        true,
      );
      return this.parseGenerationResult(result);
    } catch (error) {
      if (error instanceof RPCError && error.rpcCode === "USER_DISPLAYABLE_ERROR") {
        return {
          taskId: "",
          status: "failed",
          url: null,
          error: String(error.message),
          errorCode: String(error.rpcCode),
          metadata: null,
        };
      }
      throw error;
    }
  }

  private async listRaw(notebookId: string): Promise<unknown[]> {
    const params = [[2], notebookId, 'NOT artifact.status = "ARTIFACT_STATUS_SUGGESTED"'];
    const result = await this.core.rpcCall(
      RPCMethod.LIST_ARTIFACTS,
      params,
      `/notebook/${notebookId}`,
      true,
    );

    if (Array.isArray(result) && result.length > 0) {
      return Array.isArray(result[0]) ? (result[0] as unknown[]) : result;
    }

    return [];
  }

  private parseGenerationResult(result: unknown): GenerationStatus {
    if (Array.isArray(result) && result.length > 0 && Array.isArray(result[0])) {
      const artifactData = result[0] as unknown[];
      const artifactId = typeof artifactData[0] === "string" ? artifactData[0] : "";
      const statusCode = typeof artifactData[4] === "number" ? artifactData[4] : null;

      if (artifactId) {
        return {
          taskId: artifactId,
          status: statusCode !== null ? artifactStatusToString(statusCode) : "pending",
          url: null,
          error: null,
          errorCode: null,
          metadata: null,
        };
      }
    }

    return {
      taskId: "",
      status: "failed",
      url: null,
      error: "Generation failed - no artifact ID returned",
      errorCode: null,
      metadata: null,
    };
  }

  private isValidMediaUrl(value: unknown): boolean {
    return (
      typeof value === "string" &&
      (value.startsWith("http://") || value.startsWith("https://"))
    );
  }

  private findInfographicUrl(artifact: unknown[]): string | null {
    for (let i = artifact.length - 1; i >= 0; i -= 1) {
      const item = artifact[i];
      if (!Array.isArray(item) || !Array.isArray(item[2])) {
        continue;
      }

      const content = item[2] as unknown[];
      if (!Array.isArray(content[0]) || !Array.isArray(content[0][1])) {
        continue;
      }

      const imgData = content[0][1] as unknown[];
      const url = imgData[0];
      if (this.isValidMediaUrl(url)) {
        return url as string;
      }
    }

    return null;
  }

  private isTrustedGoogleDownloadUrl(url: string): boolean {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:") {
        return false;
      }

      const host = parsed.hostname.toLowerCase();
      return (
        host === "google.com" ||
        host.endsWith(".google.com") ||
        host === "googleusercontent.com" ||
        host.endsWith(".googleusercontent.com") ||
        host === "googleapis.com" ||
        host.endsWith(".googleapis.com")
      );
    } catch {
      return false;
    }
  }

  private async fetchFollowingRedirects(initialUrl: string): Promise<Response> {
    let currentUrl = initialUrl;

    for (let i = 0; i < 10; i += 1) {
      if (!this.isTrustedGoogleDownloadUrl(currentUrl)) {
        throw new ArtifactDownloadError("media", {
          details: `Untrusted download domain in redirect chain: ${currentUrl}`,
        });
      }

      const response = await fetch(currentUrl, {
        method: "GET",
        headers: {
          Accept: "*/*",
          Cookie: this.core.auth.cookieHeader,
        },
        redirect: "manual",
      });

      if (REDIRECT_CODES.has(response.status)) {
        const location = response.headers.get("location");
        if (!location) {
          throw new ArtifactDownloadError("media", {
            details: `Redirect response missing location header (${response.status})`,
          });
        }
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }

      return response;
    }

    throw new ArtifactDownloadError("media", {
      details: "Too many redirects while downloading artifact",
    });
  }

  private async downloadUrl(url: string, outputPath: string): Promise<string> {
    if (!this.isTrustedGoogleDownloadUrl(url)) {
      throw new ArtifactDownloadError("media", {
        details: `Untrusted download domain: ${url}`,
      });
    }

    const response = await this.fetchFollowingRedirects(url);
    if (!response.ok) {
      throw new ArtifactDownloadError("media", {
        details: `Download failed with HTTP ${response.status}`,
      });
    }

    const contentType = response.headers.get("content-type") || "";
    if (contentType.includes("text/html")) {
      throw new ArtifactDownloadError("media", {
        details:
          "Download failed: received HTML instead of media file. Authentication may have expired.",
      });
    }

    const bytes = Buffer.from(await response.arrayBuffer());
    await mkdir(dirname(outputPath), { recursive: true });

    const tempPath = `${outputPath}.tmp`;
    await writeFile(tempPath, bytes);
    await rename(tempPath, outputPath);

    return outputPath;
  }

  private selectArtifact(candidates: unknown[], artifactId: string | undefined, typeName: string): unknown[] {
    if (artifactId) {
      const found = candidates.find((a) => Array.isArray(a) && a[0] === artifactId);
      if (!found || !Array.isArray(found)) {
        throw new ArtifactNotReadyError(typeName, { artifactId });
      }
      return found;
    }

    if (candidates.length === 0) {
      throw new ArtifactNotReadyError(typeName);
    }

    const sorted = [...candidates].sort((a, b) => {
      const ta =
        Array.isArray(a) && Array.isArray(a[15]) && typeof a[15][0] === "number" ? a[15][0] : 0;
      const tb =
        Array.isArray(b) && Array.isArray(b[15]) && typeof b[15][0] === "number" ? b[15][0] : 0;
      return tb - ta;
    });

    return sorted[0] as unknown[];
  }

  private isMediaReady(artifact: unknown[], artifactType: number): boolean {
    try {
      if (artifactType === ArtifactTypeCode.AUDIO) {
        const mediaList =
          Array.isArray(artifact[6]) && Array.isArray((artifact[6] as unknown[])[5])
            ? ((artifact[6] as unknown[])[5] as unknown[])
            : [];
        if (mediaList.length === 0 || !Array.isArray(mediaList[0])) {
          return false;
        }
        return this.isValidMediaUrl((mediaList[0] as unknown[])[0]);
      }

      if (artifactType === ArtifactTypeCode.VIDEO) {
        if (!Array.isArray(artifact[8])) {
          return false;
        }

        for (const item of artifact[8] as unknown[]) {
          if (Array.isArray(item) && this.isValidMediaUrl(item[0])) {
            return true;
          }
        }

        return false;
      }

      if (artifactType === ArtifactTypeCode.INFOGRAPHIC) {
        return this.findInfographicUrl(artifact) !== null;
      }

      if (artifactType === ArtifactTypeCode.SLIDE_DECK) {
        return (
          Array.isArray(artifact[16]) &&
          (artifact[16] as unknown[]).length > 3 &&
          this.isValidMediaUrl((artifact[16] as unknown[])[3])
        );
      }

      return true;
    } catch {
      const isMedia = MEDIA_ARTIFACT_TYPES.has(artifactType);
      return !isMedia;
    }
  }

  private async getArtifactContent(notebookId: string, artifactId: string): Promise<string | null> {
    const result = await this.core.rpcCall(
      RPCMethod.GET_INTERACTIVE_HTML,
      [artifactId],
      `/notebook/${notebookId}`,
      true,
    );

    if (Array.isArray(result) && result.length > 0 && Array.isArray(result[0])) {
      const data = result[0] as unknown[];
      if (Array.isArray(data[9]) && typeof (data[9] as unknown[])[0] === "string") {
        return (data[9] as unknown[])[0] as string;
      }
    }

    return null;
  }

  private formatInteractiveContent(
    appData: Record<string, unknown>,
    title: string,
    outputFormat: "json" | "markdown" | "html",
    htmlContent: string,
    isQuiz: boolean,
  ): string {
    if (outputFormat === "html") {
      return htmlContent;
    }

    if (isQuiz) {
      const questions = Array.isArray(appData.quiz)
        ? (appData.quiz as Record<string, unknown>[])
        : [];

      if (outputFormat === "markdown") {
        return formatQuizMarkdown(title, questions);
      }

      return JSON.stringify({ title, questions }, null, 2);
    }

    const cards = Array.isArray(appData.flashcards)
      ? (appData.flashcards as Record<string, unknown>[])
      : [];

    if (outputFormat === "markdown") {
      return formatFlashcardsMarkdown(title, cards);
    }

    const normalized = cards.map((card) => ({
      front: typeof card.f === "string" ? card.f : "",
      back: typeof card.b === "string" ? card.b : "",
    }));

    return JSON.stringify({ title, cards: normalized }, null, 2);
  }

  private async downloadInteractiveArtifact(
    notebookId: string,
    outputPath: string,
    artifactId: string | undefined,
    outputFormat: "json" | "markdown" | "html",
    artifactType: "quiz" | "flashcards",
  ): Promise<string> {
    const validFormats = new Set(["json", "markdown", "html"]);
    if (!validFormats.has(outputFormat)) {
      throw new ValidationError(
        `Invalid output format: ${outputFormat}. Use one of: json, markdown, html`,
      );
    }

    const isQuiz = artifactType === "quiz";
    const defaultTitle = isQuiz ? "Untitled Quiz" : "Untitled Flashcards";

    const artifacts = isQuiz ? await this.listQuizzes(notebookId) : await this.listFlashcards(notebookId);
    const completed = artifacts.filter((artifact) => artifact.status === ArtifactStatus.COMPLETED);

    if (completed.length === 0) {
      throw new ArtifactNotReadyError(artifactType);
    }

    completed.sort((a, b) => {
      const ta = a.createdAt ? a.createdAt.getTime() : 0;
      const tb = b.createdAt ? b.createdAt.getTime() : 0;
      return tb - ta;
    });

    let artifact: Artifact;
    if (artifactId) {
      const found = completed.find((a) => a.id === artifactId);
      if (!found) {
        throw new ArtifactNotFoundError(artifactId, artifactType);
      }
      artifact = found;
    } else {
      artifact = completed[0];
    }

    const htmlContent = await this.getArtifactContent(notebookId, artifact.id);
    if (!htmlContent) {
      throw new ArtifactDownloadError(artifactType, { details: "Failed to fetch artifact content" });
    }

    const appData = extractAppData(htmlContent);
    const title = artifact.title || defaultTitle;
    const content = this.formatInteractiveContent(appData, title, outputFormat, htmlContent, isQuiz);

    await this.writeTextFile(outputPath, content);
    return outputPath;
  }

  private async writeTextFile(outputPath: string, content: string): Promise<void> {
    await mkdir(dirname(outputPath), { recursive: true });
    const tempPath = `${outputPath}.tmp`;
    try {
      await writeFile(tempPath, content, "utf8");
      await rename(tempPath, outputPath);
    } catch (error) {
      await unlink(tempPath).catch(() => undefined);
      throw error;
    }
  }
}
