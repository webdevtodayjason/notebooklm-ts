import { ClientCore } from "../core.js";
import { RPCMethod } from "../rpc/types.js";
import { isMindMapContent, parseNoteFromApiEntry, type Note } from "../types.js";

type RawNoteEntry = unknown[];

function isRawNoteEntry(value: unknown): value is RawNoteEntry {
  return Array.isArray(value) && typeof value[0] === "string";
}

export class NotesAPI {
  private core: ClientCore;

  constructor(core: ClientCore) {
    this.core = core;
  }

  async list(notebookId: string): Promise<Note[]> {
    const allItems = await this.getAllNotesAndMindMaps(notebookId);
    const notes: Note[] = [];

    for (const item of allItems) {
      if (this.isDeleted(item)) {
        continue;
      }

      const content = this.extractContent(item);
      if (!isMindMapContent(content)) {
        notes.push(parseNoteFromApiEntry(item, notebookId));
      }
    }

    return notes;
  }

  async get(notebookId: string, noteId: string): Promise<Note | null> {
    const allItems = await this.getAllNotesAndMindMaps(notebookId);
    for (const item of allItems) {
      if (item[0] === noteId) {
        return parseNoteFromApiEntry(item, notebookId);
      }
    }
    return null;
  }

  async create(notebookId: string, title = "New Note", content = ""): Promise<Note> {
    const params = [notebookId, "", [1], null, "New Note"];
    const result = await this.core.rpcCall(
      RPCMethod.CREATE_NOTE,
      params,
      `/notebook/${notebookId}`,
    );

    let noteId: string | null = null;
    if (Array.isArray(result) && result.length > 0) {
      if (Array.isArray(result[0]) && typeof result[0][0] === "string") {
        noteId = result[0][0];
      } else if (typeof result[0] === "string") {
        noteId = result[0];
      }
    }

    if (noteId) {
      await this.update(notebookId, noteId, content, title);
    }

    return {
      id: noteId ?? "",
      notebookId,
      title,
      content,
      createdAt: null,
    };
  }

  async update(notebookId: string, noteId: string, content: string, title: string): Promise<void> {
    const params = [notebookId, noteId, [[[content, title, [], 0]]]];
    await this.core.rpcCall(RPCMethod.UPDATE_NOTE, params, `/notebook/${notebookId}`, true);
  }

  async delete(notebookId: string, noteId: string): Promise<boolean> {
    const params = [notebookId, null, [noteId]];
    await this.core.rpcCall(RPCMethod.DELETE_NOTE, params, `/notebook/${notebookId}`, true);
    return true;
  }

  async listMindMaps(notebookId: string): Promise<RawNoteEntry[]> {
    const allItems = await this.getAllNotesAndMindMaps(notebookId);
    const mindMaps: RawNoteEntry[] = [];

    for (const item of allItems) {
      if (this.isDeleted(item)) {
        continue;
      }

      const content = this.extractContent(item);
      if (isMindMapContent(content)) {
        mindMaps.push(item);
      }
    }

    return mindMaps;
  }

  async deleteMindMap(notebookId: string, mindMapId: string): Promise<boolean> {
    const params = [notebookId, null, [mindMapId]];
    await this.core.rpcCall(RPCMethod.DELETE_NOTE, params, `/notebook/${notebookId}`, true);
    return true;
  }

  private async getAllNotesAndMindMaps(notebookId: string): Promise<RawNoteEntry[]> {
    const result = await this.core.rpcCall(
      RPCMethod.GET_NOTES_AND_MIND_MAPS,
      [notebookId],
      `/notebook/${notebookId}`,
      true,
    );

    if (!Array.isArray(result) || result.length === 0 || !Array.isArray(result[0])) {
      return [];
    }

    const notesList = result[0];
    const validNotes: RawNoteEntry[] = [];
    for (const item of notesList) {
      if (isRawNoteEntry(item)) {
        validNotes.push(item);
      }
    }

    return validNotes;
  }

  private isDeleted(item: RawNoteEntry): boolean {
    return item.length >= 3 && item[1] === null && item[2] === 2;
  }

  private extractContent(item: RawNoteEntry): string | null {
    if (item.length <= 1) {
      return null;
    }

    if (typeof item[1] === "string") {
      return item[1];
    }

    if (Array.isArray(item[1]) && typeof item[1][1] === "string") {
      return item[1][1];
    }

    return null;
  }
}
