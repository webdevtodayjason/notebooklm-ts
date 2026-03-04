import {
  ArtifactStatus,
  ShareAccess,
  SharePermission,
  ShareViewLevel,
  artifactStatusToString,
} from "./rpc/types.js";

export interface Notebook {
  id: string;
  title: string;
  createdAt: Date | null;
  sourcesCount: number;
  isOwner: boolean;
}

export interface SuggestedTopic {
  question: string;
  prompt: string;
}

export interface NotebookDescription {
  summary: string;
  suggestedTopics: SuggestedTopic[];
}

export enum SourceStatus {
  PROCESSING = 1,
  READY = 2,
  ERROR = 3,
  PREPARING = 5,
}

export interface Source {
  id: string;
  title: string | null;
  url: string | null;
  typeCode: number | null;
  createdAt: Date | null;
  status: SourceStatus;
}

export interface SourceFulltext {
  sourceId: string;
  title: string;
  content: string;
  typeCode: number | null;
  url: string | null;
  charCount: number;
}

export interface Note {
  id: string;
  notebookId: string;
  title: string;
  content: string;
  createdAt: Date | null;
}

export interface ConversationTurn {
  query: string;
  answer: string;
  turnNumber: number;
}

export interface ChatReference {
  sourceId: string;
  citationNumber: number | null;
  citedText: string | null;
  startChar: number | null;
  endChar: number | null;
  chunkId: string | null;
}

export interface AskResult {
  answer: string;
  conversationId: string;
  turnNumber: number;
  isFollowUp: boolean;
  references: ChatReference[];
  rawResponse: string;
}

export type ResearchSourceType = "web" | "drive";
export type ResearchMode = "fast" | "deep";

export interface ResearchSource {
  url: string;
  title: string;
}

export interface ResearchStartResult {
  taskId: string;
  reportId: string | null;
  notebookId: string;
  query: string;
  mode: ResearchMode;
}

export type ResearchStatus = "no_research" | "in_progress" | "completed";

export interface ResearchPollResult {
  taskId: string | null;
  status: ResearchStatus;
  query: string;
  sources: ResearchSource[];
  summary: string;
}

export interface ImportedResearchSource {
  id: string;
  title: string;
}

export enum ChatMode {
  DEFAULT = "default",
  LEARNING_GUIDE = "learning_guide",
  CONCISE = "concise",
  DETAILED = "detailed",
}

export enum ArtifactType {
  AUDIO = "audio",
  VIDEO = "video",
  REPORT = "report",
  QUIZ = "quiz",
  FLASHCARDS = "flashcards",
  MIND_MAP = "mind_map",
  INFOGRAPHIC = "infographic",
  SLIDE_DECK = "slide_deck",
  DATA_TABLE = "data_table",
  UNKNOWN = "unknown",
}

export interface Artifact {
  id: string;
  title: string;
  artifactTypeCode: number;
  status: number;
  createdAt: Date | null;
  url: string | null;
  variant: number | null;
  kind: ArtifactType;
}

export interface GenerationStatus {
  taskId: string;
  status: string;
  url: string | null;
  error: string | null;
  errorCode: string | null;
  metadata: Record<string, unknown> | null;
}

export interface ReportSuggestion {
  title: string;
  description: string;
  prompt: string;
  audienceLevel: number;
}

export interface SharedUser {
  email: string;
  permission: SharePermission;
  displayName: string | null;
  avatarUrl: string | null;
}

export interface ShareStatus {
  notebookId: string;
  isPublic: boolean;
  access: ShareAccess;
  viewLevel: ShareViewLevel;
  sharedUsers: SharedUser[];
  shareUrl: string | null;
}

export interface MindMapGenerationResult {
  mindMap: unknown;
  noteId: string | null;
}

export function isGenerationComplete(status: GenerationStatus): boolean {
  return status.status === "completed";
}

export function isGenerationFailed(status: GenerationStatus): boolean {
  return status.status === "failed";
}

export function isGenerationPending(status: GenerationStatus): boolean {
  return status.status === "pending";
}

export function isGenerationInProgress(status: GenerationStatus): boolean {
  return status.status === "in_progress";
}

export function isGenerationRateLimited(status: GenerationStatus): boolean {
  if (status.status !== "failed") {
    return false;
  }
  if (status.errorCode === "USER_DISPLAYABLE_ERROR") {
    return true;
  }
  const lower = (status.error || "").toLowerCase();
  return lower.includes("rate limit") || lower.includes("quota");
}

const SOURCE_STATUS_MAP: Record<number, string> = {
  [SourceStatus.PROCESSING]: "processing",
  [SourceStatus.READY]: "ready",
  [SourceStatus.ERROR]: "error",
  [SourceStatus.PREPARING]: "preparing",
};

const ARTIFACT_TYPE_CODE_MAP: Record<number, ArtifactType> = {
  1: ArtifactType.AUDIO,
  2: ArtifactType.REPORT,
  3: ArtifactType.VIDEO,
  5: ArtifactType.MIND_MAP,
  7: ArtifactType.INFOGRAPHIC,
  8: ArtifactType.SLIDE_DECK,
  9: ArtifactType.DATA_TABLE,
};

export function sourceStatusToString(statusCode: number): string {
  return SOURCE_STATUS_MAP[statusCode] ?? "unknown";
}

export function isSourceReady(source: Source): boolean {
  return source.status === SourceStatus.READY;
}

export function isSourceError(source: Source): boolean {
  return source.status === SourceStatus.ERROR;
}

function mapArtifactKind(artifactTypeCode: number, variant: number | null): ArtifactType {
  if (artifactTypeCode === 4) {
    if (variant === 1) {
      return ArtifactType.FLASHCARDS;
    }
    if (variant === 2) {
      return ArtifactType.QUIZ;
    }
    return ArtifactType.UNKNOWN;
  }
  return ARTIFACT_TYPE_CODE_MAP[artifactTypeCode] ?? ArtifactType.UNKNOWN;
}

function toDateFromUnixSeconds(value: unknown): Date | null {
  if (typeof value !== "number") {
    return null;
  }

  const date = new Date(value * 1000);
  if (Number.isNaN(date.getTime())) {
    return null;
  }

  return date;
}

export function isMindMapContent(content: string | null | undefined): boolean {
  if (!content) {
    return false;
  }
  return content.includes('"children":') || content.includes('"nodes":');
}

export function parseNoteFromApiEntry(data: unknown, notebookId: string): Note {
  const item = Array.isArray(data) ? data : [];
  const id = typeof item[0] === "string" ? item[0] : "";

  let title = "";
  let content = "";
  let createdAt: Date | null = null;

  if (typeof item[1] === "string") {
    content = item[1];
  } else if (Array.isArray(item[1])) {
    const inner = item[1];
    if (typeof inner[1] === "string") {
      content = inner[1];
    }
    if (typeof inner[4] === "string") {
      title = inner[4];
    }
    if (Array.isArray(inner[2]) && Array.isArray(inner[2][2])) {
      createdAt = toDateFromUnixSeconds((inner[2][2] as unknown[])[0]);
    }
  }

  return {
    id,
    notebookId,
    title,
    content,
    createdAt,
  };
}

export function parseMindMapArtifactFromNoteEntry(data: unknown): Artifact | null {
  if (!Array.isArray(data) || data.length === 0) {
    return null;
  }

  const id = typeof data[0] === "string" ? data[0] : "";
  if (!id) {
    return null;
  }

  if (data.length >= 3 && data[1] === null && data[2] === 2) {
    return null;
  }

  let title = "";
  let createdAt: Date | null = null;

  if (Array.isArray(data[1])) {
    const inner = data[1];
    if (typeof inner[4] === "string") {
      title = inner[4];
    }
    if (Array.isArray(inner[2]) && Array.isArray(inner[2][2])) {
      createdAt = toDateFromUnixSeconds((inner[2][2] as unknown[])[0]);
    }
  }

  return {
    id,
    title,
    artifactTypeCode: 5,
    status: ArtifactStatus.COMPLETED,
    createdAt,
    url: null,
    variant: null,
    kind: ArtifactType.MIND_MAP,
  };
}

function toSharePermission(value: unknown): SharePermission {
  if (
    value === SharePermission.OWNER ||
    value === SharePermission.EDITOR ||
    value === SharePermission.VIEWER ||
    value === SharePermission._REMOVE
  ) {
    return value;
  }
  return SharePermission.VIEWER;
}

export function parseSharedUserFromApiResponse(data: unknown): SharedUser {
  const row = Array.isArray(data) ? data : [];
  const email = typeof row[0] === "string" ? row[0] : "";
  const permission = toSharePermission(row[1]);

  let displayName: string | null = null;
  let avatarUrl: string | null = null;

  if (Array.isArray(row[3])) {
    const userInfo = row[3];
    displayName = typeof userInfo[0] === "string" ? userInfo[0] : null;
    avatarUrl = typeof userInfo[1] === "string" ? userInfo[1] : null;
  }

  return {
    email,
    permission,
    displayName,
    avatarUrl,
  };
}

export function parseShareStatusFromApiResponse(data: unknown, notebookId: string): ShareStatus {
  const list = Array.isArray(data) ? data : [];

  const sharedUsers: SharedUser[] = [];
  if (Array.isArray(list[0])) {
    for (const entry of list[0]) {
      if (Array.isArray(entry)) {
        sharedUsers.push(parseSharedUserFromApiResponse(entry));
      }
    }
  }

  let isPublic = false;
  if (Array.isArray(list[1]) && list[1].length > 0) {
    isPublic = Boolean(list[1][0]);
  }

  return {
    notebookId,
    isPublic,
    access: isPublic ? ShareAccess.ANYONE_WITH_LINK : ShareAccess.RESTRICTED,
    viewLevel: ShareViewLevel.FULL_NOTEBOOK,
    sharedUsers,
    shareUrl: isPublic ? `https://notebooklm.google.com/notebook/${notebookId}` : null,
  };
}

export function parseArtifactFromApiResponse(data: unknown): Artifact {
  const list = Array.isArray(data) ? data : [];

  const id = typeof list[0] === "string" ? list[0] : "";
  const title = typeof list[1] === "string" ? list[1] : "";
  const artifactTypeCode = typeof list[2] === "number" ? list[2] : 0;
  const status = typeof list[4] === "number" ? list[4] : 0;

  let createdAt: Date | null = null;
  const ts = Array.isArray(list[15]) ? list[15] : [];
  if (typeof ts[0] === "number") {
    const d = new Date(ts[0] * 1000);
    if (!Number.isNaN(d.getTime())) {
      createdAt = d;
    }
  }

  let variant: number | null = null;
  const options = Array.isArray(list[9]) ? list[9] : [];
  const optionValues = Array.isArray(options[1]) ? options[1] : [];
  if (typeof optionValues[0] === "number") {
    variant = optionValues[0];
  }

  return {
    id,
    title,
    artifactTypeCode,
    status,
    createdAt,
    url: null,
    variant,
    kind: mapArtifactKind(artifactTypeCode, variant),
  };
}

export function parseReportSuggestionFromApiEntry(data: unknown): ReportSuggestion | null {
  if (!Array.isArray(data) || data.length < 5) {
    return null;
  }

  return {
    title: typeof data[0] === "string" ? data[0] : "",
    description: typeof data[1] === "string" ? data[1] : "",
    prompt: typeof data[4] === "string" ? data[4] : "",
    audienceLevel: typeof data[5] === "number" ? data[5] : 2,
  };
}

export function artifactStatusStringFromArtifact(artifact: Artifact): string {
  return artifactStatusToString(artifact.status);
}

export function isArtifactCompleted(artifact: Artifact): boolean {
  return artifact.status === ArtifactStatus.COMPLETED;
}

export function isArtifactProcessing(artifact: Artifact): boolean {
  return artifact.status === ArtifactStatus.PROCESSING;
}

export function isArtifactPending(artifact: Artifact): boolean {
  return artifact.status === ArtifactStatus.PENDING;
}

export function isArtifactFailed(artifact: Artifact): boolean {
  return artifact.status === ArtifactStatus.FAILED;
}

export function parseNotebookFromApiResponse(data: unknown): Notebook {
  const list = Array.isArray(data) ? data : [];

  const rawTitle = typeof list[0] === "string" ? list[0] : "";
  const title = rawTitle.replace("thought\n", "").trim();
  const id = typeof list[2] === "string" ? list[2] : "";

  let createdAt: Date | null = null;
  const metadata = Array.isArray(list[5]) ? list[5] : [];
  const created = Array.isArray(metadata[5]) ? metadata[5] : [];
  if (typeof created[0] === "number") {
    const d = new Date(created[0] * 1000);
    if (!Number.isNaN(d.getTime())) {
      createdAt = d;
    }
  }

  const isOwner = metadata.length > 1 ? metadata[1] === false : true;

  return {
    id,
    title,
    createdAt,
    sourcesCount: 0,
    isOwner,
  };
}

export function parseNotebookDescriptionFromSummaryResponse(data: unknown): NotebookDescription {
  const list = Array.isArray(data) ? data : [];

  let summary = "";
  const summaryPayload = Array.isArray(list[0]) ? list[0] : [];
  if (typeof summaryPayload[0] === "string") {
    summary = summaryPayload[0];
  }

  const suggestedTopics: SuggestedTopic[] = [];
  const topicSection = Array.isArray(list[1]) ? list[1] : [];
  const topicRows = Array.isArray(topicSection[0]) ? topicSection[0] : [];

  for (const item of topicRows) {
    if (!Array.isArray(item)) {
      continue;
    }
    const question = typeof item[0] === "string" ? item[0] : "";
    const prompt = typeof item[1] === "string" ? item[1] : "";
    suggestedTopics.push({ question, prompt });
  }

  return { summary, suggestedTopics };
}

function toSourceStatus(value: unknown): SourceStatus {
  if (
    value === SourceStatus.PROCESSING ||
    value === SourceStatus.READY ||
    value === SourceStatus.ERROR ||
    value === SourceStatus.PREPARING
  ) {
    return value;
  }
  return SourceStatus.READY;
}

function extractUrlFromMetadata(metadata: unknown[]): string | null {
  const urls = Array.isArray(metadata[7]) ? metadata[7] : [];
  return typeof urls[0] === "string" ? urls[0] : null;
}

export function parseSourceFromNotebookListEntry(data: unknown): Source | null {
  if (!Array.isArray(data) || data.length === 0) {
    return null;
  }

  const rawIdHolder = data[0];
  const sourceId =
    Array.isArray(rawIdHolder) && typeof rawIdHolder[0] === "string"
      ? rawIdHolder[0]
      : typeof rawIdHolder === "string"
        ? rawIdHolder
        : "";

  if (!sourceId) {
    return null;
  }

  const title = typeof data[1] === "string" ? data[1] : null;
  const metadata = Array.isArray(data[2]) ? data[2] : [];
  const url = extractUrlFromMetadata(metadata);

  let createdAt: Date | null = null;
  const ts = Array.isArray(metadata[2]) ? metadata[2] : [];
  if (typeof ts[0] === "number") {
    const d = new Date(ts[0] * 1000);
    if (!Number.isNaN(d.getTime())) {
      createdAt = d;
    }
  }

  const typeCode = typeof metadata[4] === "number" ? metadata[4] : null;

  const statusArray = Array.isArray(data[3]) ? data[3] : [];
  const status = toSourceStatus(statusArray[1]);

  return {
    id: sourceId,
    title,
    url,
    typeCode,
    createdAt,
    status,
  };
}

function maybeParseNestedEntry(entry: unknown): Source | null {
  if (!Array.isArray(entry) || entry.length === 0) {
    return null;
  }

  let payload: unknown[] | null = null;

  if (Array.isArray(entry[0]) && Array.isArray(entry[0][0])) {
    payload = entry[0] as unknown[];
  } else if (Array.isArray(entry[0])) {
    payload = entry;
  }

  if (!payload) {
    return null;
  }

  const idHolder = payload[0];
  const sourceId =
    Array.isArray(idHolder) && typeof idHolder[0] === "string"
      ? idHolder[0]
      : typeof idHolder === "string"
        ? idHolder
        : "";

  if (!sourceId) {
    return null;
  }

  const title = typeof payload[1] === "string" ? payload[1] : null;
  const metadata = Array.isArray(payload[2]) ? payload[2] : [];
  const url = extractUrlFromMetadata(metadata);
  const typeCode = typeof metadata[4] === "number" ? metadata[4] : null;

  return {
    id: sourceId,
    title,
    url,
    typeCode,
    createdAt: null,
    status: SourceStatus.READY,
  };
}

export function parseSourceFromApiResponse(data: unknown): Source {
  if (!Array.isArray(data)) {
    throw new Error("Invalid source response payload");
  }

  const nested = maybeParseNestedEntry(data);
  if (nested) {
    return nested;
  }

  const sourceId = typeof data[0] === "string" ? data[0] : "";
  const title = typeof data[1] === "string" ? data[1] : null;

  return {
    id: sourceId,
    title,
    url: null,
    typeCode: null,
    createdAt: null,
    status: SourceStatus.READY,
  };
}
