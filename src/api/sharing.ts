import { ClientCore } from "../core.js";
import { ValidationError } from "../errors.js";
import {
  RPCMethod,
  ShareAccess,
  SharePermission,
  ShareViewLevel,
} from "../rpc/types.js";
import { type ShareStatus, parseShareStatusFromApiResponse } from "../types.js";

export class SharingAPI {
  private core: ClientCore;

  constructor(core: ClientCore) {
    this.core = core;
  }

  async getStatus(notebookId: string): Promise<ShareStatus> {
    const result = await this.core.rpcCall(
      RPCMethod.GET_SHARE_STATUS,
      [notebookId, [2]],
      `/notebook/${notebookId}`,
    );
    return parseShareStatusFromApiResponse(result, notebookId);
  }

  async setPublic(notebookId: string, isPublic: boolean): Promise<ShareStatus> {
    const access = isPublic ? ShareAccess.ANYONE_WITH_LINK : ShareAccess.RESTRICTED;
    const params = [[[notebookId, null, [access], [access, ""]]], 1, null, [2]];
    await this.core.rpcCall(RPCMethod.SHARE_NOTEBOOK, params, `/notebook/${notebookId}`, true);
    return this.getStatus(notebookId);
  }

  async setViewLevel(notebookId: string, level: ShareViewLevel): Promise<ShareStatus> {
    const params = [
      notebookId,
      [[null, null, null, null, null, null, null, null, [[level]]]],
    ];
    await this.core.rpcCall(RPCMethod.RENAME_NOTEBOOK, params, `/notebook/${notebookId}`, true);

    const status = await this.getStatus(notebookId);
    return {
      ...status,
      viewLevel: level,
    };
  }

  async addUser(
    notebookId: string,
    email: string,
    permission: SharePermission = SharePermission.VIEWER,
    notify = true,
    welcomeMessage = "",
  ): Promise<ShareStatus> {
    if (permission === SharePermission.OWNER) {
      throw new ValidationError("Cannot assign OWNER permission");
    }
    if (permission === SharePermission._REMOVE) {
      throw new ValidationError("Use removeUser() instead");
    }

    const messageFlag = welcomeMessage ? 0 : 1;
    const notifyFlag = notify ? 1 : 0;

    const params = [
      [[notebookId, [[email, null, permission]], null, [messageFlag, welcomeMessage]]],
      notifyFlag,
      null,
      [2],
    ];
    await this.core.rpcCall(RPCMethod.SHARE_NOTEBOOK, params, `/notebook/${notebookId}`, true);
    return this.getStatus(notebookId);
  }

  async updateUser(
    notebookId: string,
    email: string,
    permission: SharePermission,
  ): Promise<ShareStatus> {
    return this.addUser(notebookId, email, permission, false);
  }

  async removeUser(notebookId: string, email: string): Promise<ShareStatus> {
    const params = [
      [[notebookId, [[email, null, SharePermission._REMOVE]], null, [0, ""]]],
      0,
      null,
      [2],
    ];
    await this.core.rpcCall(RPCMethod.SHARE_NOTEBOOK, params, `/notebook/${notebookId}`, true);
    return this.getStatus(notebookId);
  }
}
