import { loadApiEnv, loadLocalEnvFiles } from "../../../../packages/shared/src/env.js";

export function getApiEnv() {
  loadLocalEnvFiles();
  return loadApiEnv();
}

