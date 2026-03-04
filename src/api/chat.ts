import { randomUUID } from "node:crypto";

import { ClientCore } from "../core.js";
import { ChatError, NetworkError, ValidationError } from "../errors.js";
import { QUERY_URL, ChatGoal, ChatResponseLength, RPCMethod } from "../rpc/types.js";
import { AskResult, ChatMode, ChatReference, ConversationTurn } from "../types.js";

const DEFAULT_BL = "boq_labs-tailwind-frontend_20260301.03_p0";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface ChunkParseResult {
  text: string | null;
  isAnswer: boolean;
  references: ChatReference[];
  serverConversationId: string | null;
}

export class ChatAPI {
  private core: ClientCore;

  constructor(core: ClientCore) {
    this.core = core;
  }

  async ask(
    notebookId: string,
    question: string,
    sourceIds: string[] | null = null,
    conversationId: string | null = null,
  ): Promise<AskResult> {
    const resolvedSourceIds = sourceIds ?? (await this.core.getSourceIds(notebookId));

    const isNewConversation = conversationId === null;
    let activeConversationId = conversationId;
    const conversationHistory =
      isNewConversation || !activeConversationId
        ? null
        : this.buildConversationHistory(activeConversationId);

    if (!activeConversationId) {
      activeConversationId = randomUUID();
    }

    const sourcesArray = resolvedSourceIds.length > 0 ? resolvedSourceIds.map((sid) => [[sid]]) : [];

    const params = [
      sourcesArray,
      question,
      conversationHistory,
      [2, null, [1], [1]],
      activeConversationId,
      null,
      null,
      notebookId,
      1,
    ];

    const paramsJson = JSON.stringify(params);
    const requestJson = JSON.stringify([null, paramsJson]);

    const bodyParts = [`f.req=${encodeURIComponent(requestJson)}`];
    if (this.core.auth.csrfToken) {
      bodyParts.push(`at=${encodeURIComponent(this.core.auth.csrfToken)}`);
    }
    const body = `${bodyParts.join("&")}&`;

    const urlParams = new URLSearchParams({
      bl: process.env.NOTEBOOKLM_BL || DEFAULT_BL,
      hl: "en",
      _reqid: String(this.core.nextRequestId()),
      rt: "c",
    });
    if (this.core.auth.sessionId) {
      urlParams.set("f.sid", this.core.auth.sessionId);
    }

    const url = `${QUERY_URL}?${urlParams.toString()}`;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.core.requestTimeoutMs);

    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
          Cookie: this.core.auth.cookieHeader,
        },
        body,
        signal: controller.signal,
      });
    } catch (error) {
      if ((error as Error).name === "AbortError") {
        throw new NetworkError(`Chat request timed out: ${(error as Error).message}`, {
          originalError: error,
        });
      }
      throw new NetworkError(`Chat request failed: ${(error as Error).message}`, {
        originalError: error,
      });
    } finally {
      clearTimeout(timeout);
    }

    if (!response.ok) {
      throw new ChatError(`Chat request failed with HTTP ${response.status}`);
    }

    const responseText = await response.text();
    const parsed = this.parseAskResponseWithReferences(responseText);

    if (parsed.serverConversationId) {
      activeConversationId = parsed.serverConversationId;
    }

    const turns = this.core.getCachedConversation(activeConversationId);
    let turnNumber = turns.length;

    if (parsed.answer) {
      turnNumber = turns.length + 1;
      this.core.cacheConversationTurn(
        activeConversationId,
        question,
        parsed.answer,
        turnNumber,
      );
    }

    return {
      answer: parsed.answer,
      conversationId: activeConversationId,
      turnNumber,
      isFollowUp: !isNewConversation,
      references: parsed.references,
      rawResponse: responseText.slice(0, 1000),
    };
  }

  async getConversationTurns(
    notebookId: string,
    conversationId: string,
    limit = 2,
  ): Promise<unknown> {
    const params = [[], null, null, conversationId, limit];
    return this.core.rpcCall(
      RPCMethod.GET_CONVERSATION_TURNS,
      params,
      `/notebook/${notebookId}`,
    );
  }

  async getConversationId(notebookId: string): Promise<string | null> {
    const params = [[], null, notebookId, 1];
    const raw = await this.core.rpcCall(
      RPCMethod.GET_LAST_CONVERSATION_ID,
      params,
      `/notebook/${notebookId}`,
    );

    if (!Array.isArray(raw)) {
      return null;
    }

    for (const group of raw) {
      if (!Array.isArray(group)) {
        continue;
      }
      for (const conv of group) {
        if (Array.isArray(conv) && typeof conv[0] === "string") {
          return conv[0];
        }
      }
    }

    return null;
  }

  async getHistory(
    notebookId: string,
    limit = 100,
    conversationId: string | null = null,
  ): Promise<Array<[string, string]>> {
    const convId = conversationId ?? (await this.getConversationId(notebookId));
    if (!convId) {
      return [];
    }

    let turnsData: unknown;
    try {
      turnsData = await this.getConversationTurns(notebookId, convId, limit);
    } catch (error) {
      if (error instanceof ChatError || error instanceof NetworkError) {
        return [];
      }
      throw error;
    }

    if (Array.isArray(turnsData) && Array.isArray(turnsData[0])) {
      turnsData = [Array.from((turnsData[0] as unknown[]).slice().reverse())];
    }

    return ChatAPI.parseTurnsToQaPairs(turnsData);
  }

  getCachedTurns(conversationId: string): ConversationTurn[] {
    return this.core.getCachedConversation(conversationId).map((turn) => ({
      query: turn.query,
      answer: turn.answer,
      turnNumber: turn.turnNumber,
    }));
  }

  clearCache(conversationId?: string): boolean {
    return this.core.clearConversationCache(conversationId);
  }

  async configure(
    notebookId: string,
    goal: ChatGoal = ChatGoal.DEFAULT,
    responseLength: ChatResponseLength = ChatResponseLength.DEFAULT,
    customPrompt: string | null = null,
  ): Promise<void> {
    if (goal === ChatGoal.CUSTOM && !customPrompt) {
      throw new ValidationError("customPrompt is required when goal is CUSTOM");
    }

    const goalArray = goal === ChatGoal.CUSTOM ? [goal, customPrompt] : [goal];

    const chatSettings = [goalArray, [responseLength]];
    const params = [
      notebookId,
      [[null, null, null, null, null, null, null, chatSettings]],
    ];

    await this.core.rpcCall(
      RPCMethod.RENAME_NOTEBOOK,
      params,
      `/notebook/${notebookId}`,
      true,
    );
  }

  async setMode(notebookId: string, mode: ChatMode): Promise<void> {
    const modeConfig: Record<ChatMode, [ChatGoal, ChatResponseLength, string | null]> = {
      [ChatMode.DEFAULT]: [ChatGoal.DEFAULT, ChatResponseLength.DEFAULT, null],
      [ChatMode.LEARNING_GUIDE]: [ChatGoal.LEARNING_GUIDE, ChatResponseLength.LONGER, null],
      [ChatMode.CONCISE]: [ChatGoal.DEFAULT, ChatResponseLength.SHORTER, null],
      [ChatMode.DETAILED]: [ChatGoal.DEFAULT, ChatResponseLength.LONGER, null],
    };

    const [goal, length, prompt] = modeConfig[mode];
    await this.configure(notebookId, goal, length, prompt);
  }

  private buildConversationHistory(conversationId: string): Array<[string, null, number]> | null {
    const turns = this.core.getCachedConversation(conversationId);
    if (turns.length === 0) {
      return null;
    }

    const history: Array<[string, null, number]> = [];
    for (const turn of turns) {
      history.push([turn.answer, null, 2]);
      history.push([turn.query, null, 1]);
    }

    return history;
  }

  private parseAskResponseWithReferences(responseText: string): {
    answer: string;
    references: ChatReference[];
    serverConversationId: string | null;
  } {
    let text = responseText;
    if (text.startsWith(")]}'")) {
      text = text.slice(4);
    }

    const lines = text.trim().split("\n");

    let bestMarkedAnswer = "";
    let bestUnmarkedAnswer = "";
    const allReferences: ChatReference[] = [];
    let serverConversationId: string | null = null;

    const processChunk = (jsonStr: string): void => {
      const parsed = this.extractAnswerAndRefsFromChunk(jsonStr);
      if (parsed.text) {
        if (parsed.isAnswer && parsed.text.length > bestMarkedAnswer.length) {
          bestMarkedAnswer = parsed.text;
        } else if (!parsed.isAnswer && parsed.text.length > bestUnmarkedAnswer.length) {
          bestUnmarkedAnswer = parsed.text;
        }
      }

      allReferences.push(...parsed.references);
      if (parsed.serverConversationId) {
        serverConversationId = parsed.serverConversationId;
      }
    };

    let i = 0;
    while (i < lines.length) {
      const line = lines[i]?.trim() ?? "";
      if (!line) {
        i += 1;
        continue;
      }

      if (/^\d+$/.test(line)) {
        i += 1;
        if (i < lines.length) {
          processChunk(lines[i]);
        }
        i += 1;
        continue;
      }

      processChunk(line);
      i += 1;
    }

    const answer = bestMarkedAnswer || bestUnmarkedAnswer || "";

    for (let idx = 0; idx < allReferences.length; idx += 1) {
      if (allReferences[idx].citationNumber === null) {
        allReferences[idx].citationNumber = idx + 1;
      }
    }

    return { answer, references: allReferences, serverConversationId };
  }

  private extractAnswerAndRefsFromChunk(jsonStr: string): ChunkParseResult {
    const empty: ChunkParseResult = {
      text: null,
      isAnswer: false,
      references: [],
      serverConversationId: null,
    };

    let data: unknown;
    try {
      data = JSON.parse(jsonStr);
    } catch {
      return empty;
    }

    if (!Array.isArray(data)) {
      return empty;
    }

    for (const item of data) {
      if (!Array.isArray(item) || item.length < 3 || item[0] !== "wrb.fr") {
        continue;
      }

      const innerJson = item[2];
      if (typeof innerJson !== "string") {
        if (Array.isArray(item[5])) {
          this.raiseIfRateLimited(item[5]);
        }
        continue;
      }

      let innerData: unknown;
      try {
        innerData = JSON.parse(innerJson);
      } catch {
        continue;
      }

      if (!Array.isArray(innerData) || !Array.isArray(innerData[0])) {
        continue;
      }

      const first = innerData[0] as unknown[];
      const text = typeof first[0] === "string" ? first[0] : null;
      if (!text) {
        continue;
      }

      const isAnswer =
        Array.isArray(first[4]) && first[4].length > 0 && first[4][first[4].length - 1] === 1;

      let serverConversationId: string | null = null;
      if (Array.isArray(first[2]) && typeof first[2][0] === "string") {
        serverConversationId = first[2][0];
      }

      return {
        text,
        isAnswer,
        references: this.parseCitations(first),
        serverConversationId,
      };
    }

    return empty;
  }

  private raiseIfRateLimited(errorPayload: unknown[]): void {
    if (!Array.isArray(errorPayload[2])) {
      return;
    }

    for (const entry of errorPayload[2]) {
      if (
        Array.isArray(entry) &&
        typeof entry[0] === "string" &&
        entry[0].includes("UserDisplayableError")
      ) {
        throw new ChatError(
          "Chat request was rate limited or rejected by the API. Wait a few seconds and try again.",
        );
      }
    }
  }

  private parseCitations(first: unknown[]): ChatReference[] {
    if (!Array.isArray(first[4]) || !Array.isArray(first[4][3])) {
      return [];
    }

    const citations = first[4][3] as unknown[];
    const refs: ChatReference[] = [];

    for (const cite of citations) {
      const ref = this.parseSingleCitation(cite);
      if (ref) {
        refs.push(ref);
      }
    }

    return refs;
  }

  private parseSingleCitation(cite: unknown): ChatReference | null {
    if (!Array.isArray(cite) || !Array.isArray(cite[1])) {
      return null;
    }

    const citeInner = cite[1] as unknown[];

    const sourceId = this.extractUuidFromNested(citeInner[5]);
    if (!sourceId) {
      return null;
    }

    let chunkId: string | null = null;
    if (Array.isArray(cite[0]) && typeof cite[0][0] === "string") {
      chunkId = cite[0][0];
    }

    const { citedText, startChar, endChar } = this.extractTextPassages(citeInner);

    return {
      sourceId,
      citationNumber: null,
      citedText,
      startChar,
      endChar,
      chunkId,
    };
  }

  private extractTextPassages(citeInner: unknown[]): {
    citedText: string | null;
    startChar: number | null;
    endChar: number | null;
  } {
    if (!Array.isArray(citeInner[4])) {
      return { citedText: null, startChar: null, endChar: null };
    }

    const texts: string[] = [];
    let startChar: number | null = null;
    let endChar: number | null = null;

    for (const passageWrapper of citeInner[4] as unknown[]) {
      if (!Array.isArray(passageWrapper) || !Array.isArray(passageWrapper[0])) {
        continue;
      }

      const passageData = passageWrapper[0] as unknown[];
      if (passageData.length < 3) {
        continue;
      }

      if (startChar === null && typeof passageData[0] === "number") {
        startChar = passageData[0];
      }
      if (typeof passageData[1] === "number") {
        endChar = passageData[1];
      }

      this.collectTextsFromNested(passageData[2], texts);
    }

    return {
      citedText: texts.length > 0 ? texts.join(" ") : null,
      startChar,
      endChar,
    };
  }

  private collectTextsFromNested(nested: unknown, texts: string[]): void {
    if (!Array.isArray(nested)) {
      return;
    }

    for (const nestedGroup of nested) {
      if (!Array.isArray(nestedGroup)) {
        continue;
      }

      for (const inner of nestedGroup) {
        if (!Array.isArray(inner) || inner.length < 3) {
          continue;
        }

        const textValue = inner[2];
        if (typeof textValue === "string" && textValue.trim()) {
          texts.push(textValue.trim());
        } else if (Array.isArray(textValue)) {
          for (const item of textValue) {
            if (typeof item === "string" && item.trim()) {
              texts.push(item.trim());
            }
          }
        }
      }
    }
  }

  private extractUuidFromNested(data: unknown, maxDepth = 10): string | null {
    if (maxDepth <= 0 || data === null || data === undefined) {
      return null;
    }

    if (typeof data === "string") {
      return UUID_PATTERN.test(data) ? data : null;
    }

    if (Array.isArray(data)) {
      for (const item of data) {
        const candidate = this.extractUuidFromNested(item, maxDepth - 1);
        if (candidate) {
          return candidate;
        }
      }
    }

    return null;
  }

  private static parseTurnsToQaPairs(turnsData: unknown): Array<[string, string]> {
    if (!Array.isArray(turnsData) || !Array.isArray(turnsData[0])) {
      return [];
    }

    const turns = turnsData[0] as unknown[];
    const pairs: Array<[string, string]> = [];

    let i = 0;
    while (i < turns.length) {
      const turn = turns[i];

      if (!Array.isArray(turn) || turn.length < 3) {
        i += 1;
        continue;
      }

      if (turn[2] === 1 && typeof turn[3] === "string") {
        const question = turn[3];
        let answer = "";

        if (i + 1 < turns.length) {
          const nextTurn = turns[i + 1];
          if (
            Array.isArray(nextTurn) &&
            nextTurn[2] === 2 &&
            Array.isArray(nextTurn[4]) &&
            Array.isArray(nextTurn[4][0]) &&
            typeof nextTurn[4][0][0] === "string"
          ) {
            answer = nextTurn[4][0][0];
            i += 1;
          }
        }

        pairs.push([question, answer]);
      }

      i += 1;
    }

    return pairs;
  }
}
