import { ClientCore } from "../core.js";
import { RPCMethod } from "../rpc/types.js";
import {
  type Notebook,
  type NotebookDescription,
  parseNotebookDescriptionFromSummaryResponse,
  parseNotebookFromApiResponse,
} from "../types.js";

export class NotebooksAPI {
  private core: ClientCore;

  constructor(core: ClientCore) {
    this.core = core;
  }

  async list(): Promise<Notebook[]> {
    const params = [null, 1, null, [2]];
    const result = await this.core.rpcCall(RPCMethod.LIST_NOTEBOOKS, params);

    if (!Array.isArray(result) || result.length === 0) {
      return [];
    }

    const rawNotebooks = Array.isArray(result[0]) ? result[0] : result;
    return rawNotebooks.map((nb) => parseNotebookFromApiResponse(nb));
  }

  async create(title: string): Promise<Notebook> {
    const params = [title, null, null, [2], [1]];
    const result = await this.core.rpcCall(RPCMethod.CREATE_NOTEBOOK, params);
    return parseNotebookFromApiResponse(result);
  }

  async get(notebookId: string): Promise<Notebook> {
    const params = [notebookId, null, [2], null, 0];
    const result = await this.core.rpcCall(
      RPCMethod.GET_NOTEBOOK,
      params,
      `/notebook/${notebookId}`,
    );

    const nbInfo = Array.isArray(result) && result.length > 0 ? result[0] : [];
    return parseNotebookFromApiResponse(nbInfo);
  }

  async delete(notebookId: string): Promise<boolean> {
    const params = [[notebookId], [2]];
    await this.core.rpcCall(RPCMethod.DELETE_NOTEBOOK, params);
    return true;
  }

  async rename(notebookId: string, newTitle: string): Promise<Notebook> {
    const params = [notebookId, [[null, null, null, [null, newTitle]]]];
    await this.core.rpcCall(RPCMethod.RENAME_NOTEBOOK, params, "/", true);
    return this.get(notebookId);
  }

  async getSummary(notebookId: string): Promise<string> {
    const params = [notebookId, [2]];
    const result = await this.core.rpcCall(
      RPCMethod.SUMMARIZE,
      params,
      `/notebook/${notebookId}`,
    );

    if (Array.isArray(result) && result.length > 0) {
      return typeof result[0] === "string" ? result[0] : "";
    }

    return "";
  }

  async getDescription(notebookId: string): Promise<NotebookDescription> {
    const params = [notebookId, [2]];
    const result = await this.core.rpcCall(
      RPCMethod.SUMMARIZE,
      params,
      `/notebook/${notebookId}`,
    );

    return parseNotebookDescriptionFromSummaryResponse(result);
  }

  async removeFromRecent(notebookId: string): Promise<void> {
    await this.core.rpcCall(RPCMethod.REMOVE_RECENTLY_VIEWED, [notebookId], "/", true);
  }

  async getRaw(notebookId: string): Promise<unknown> {
    const params = [notebookId, null, [2], null, 0];
    return this.core.rpcCall(RPCMethod.GET_NOTEBOOK, params, `/notebook/${notebookId}`);
  }
}
