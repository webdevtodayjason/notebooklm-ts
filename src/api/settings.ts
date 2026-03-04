import { ClientCore } from "../core.js";
import { RPCMethod } from "../rpc/types.js";

function extractNestedValue(data: unknown, path: number[]): string | null {
  let current: unknown = data;
  for (const index of path) {
    if (!Array.isArray(current)) {
      return null;
    }
    current = current[index];
  }

  return typeof current === "string" && current ? current : null;
}

export class SettingsAPI {
  private static readonly SET_LANGUAGE_PATH = [2, 4, 0];
  private static readonly GET_SETTINGS_PATH = [0, 2, 4, 0];

  private core: ClientCore;

  constructor(core: ClientCore) {
    this.core = core;
  }

  async setOutputLanguage(language: string): Promise<string | null> {
    if (!language) {
      return null;
    }

    const params = [[[null, [[null, null, null, null, [language]]]]]];
    const result = await this.core.rpcCall(RPCMethod.SET_USER_SETTINGS, params, "/");
    return extractNestedValue(result, SettingsAPI.SET_LANGUAGE_PATH);
  }

  async getOutputLanguage(): Promise<string | null> {
    const params = [null, [1, null, null, null, null, null, null, null, null, null, [1]]];
    const result = await this.core.rpcCall(RPCMethod.GET_USER_SETTINGS, params, "/");
    return extractNestedValue(result, SettingsAPI.GET_SETTINGS_PATH);
  }
}
