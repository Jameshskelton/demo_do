import { fileURLToPath } from "node:url";

import { getWorkerEnv } from "./lib/env.js";
import { pollSpacesConfig } from "./poll-spaces.js";
import { reconcileJobsConfig } from "./reconcile-jobs.js";

export function validateWorkerConfig() {
  const env = getWorkerEnv();

  return {
    env,
    poller: pollSpacesConfig(env),
    reconciler: reconcileJobsConfig(env)
  };
}

const isDirectExecution = process.argv[1] === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  const config = validateWorkerConfig();

  console.log("Worker config validation succeeded.");
  console.log(
    JSON.stringify(
      {
        allowedContentTypes: config.env.ALLOWED_CONTENT_TYPES,
        pollPrefix: config.poller.pollPrefix,
        pollIntervalMs: config.poller.pollIntervalMs,
        reconcileBatchSize: config.poller.reconcileBatchSize,
        functionsActionName: config.reconciler.actionName,
        gradientModelId: config.reconciler.gradientModelId,
        resultBucket: config.reconciler.resultBucket,
        maxRetryAttempts: config.reconciler.maxRetryAttempts
      },
      null,
      2
    )
  );
}
