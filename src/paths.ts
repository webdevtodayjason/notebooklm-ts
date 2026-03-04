import path from "node:path";
import os from "node:os";

export function getHomeDir(): string {
  const envHome = process.env.NOTEBOOKLM_HOME?.trim();
  if (envHome) {
    return path.resolve(envHome);
  }
  return path.join(os.homedir(), ".notebooklm");
}

export function getStoragePath(): string {
  return path.join(getHomeDir(), "storage_state.json");
}
