import {
  loadApiEnv,
  loadFunctionEnv,
  loadLocalEnvFiles,
  loadWorkerEnv,
  sanitizeEnv
} from "../packages/shared/src/env.js";

loadLocalEnvFiles();

const configs = {
  api: sanitizeEnv(loadApiEnv()),
  worker: sanitizeEnv(loadWorkerEnv()),
  function: sanitizeEnv(loadFunctionEnv())
};

console.log("Foundation config validation succeeded.");
console.log(JSON.stringify(configs, null, 2));

