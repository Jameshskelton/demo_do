import { loadLocalEnvFiles, loadWorkerEnv } from "../../../../packages/shared/src/env.js";

export function getWorkerEnv() {
  loadLocalEnvFiles();
  return loadWorkerEnv();
}

