import { setTimeout as delay } from "node:timers/promises";

import { createLogger } from "../../../packages/shared/src/logger.js";
import { getWorkerEnv } from "./lib/env.js";
import { createDbPool, createIngestJobRepository } from "../../api/src/services/db.js";
import { createFunctionsService, getFunctionsConfig } from "../../api/src/services/functions.js";
import { createJobsService } from "../../api/src/services/jobs.js";
import { createJobDispatchService } from "../../api/src/services/job-dispatch.js";
import {
  createSpacesClient,
  createSpacesService,
  getSpacesConfig
} from "../../api/src/services/spaces.js";
import { createWorkerRuntime } from "./runtime.js";

const env = getWorkerEnv();
const logger = createLogger("worker.runner");
const pool = createDbPool({
  databaseUrl: env.DATABASE_URL
});
const repository = createIngestJobRepository(pool);
const spacesConfig = getSpacesConfig({
  ...env,
  SPACES_FORCE_PATH_STYLE: false,
  UPLOAD_URL_TTL_SECONDS: 900
});
const spacesClient = createSpacesClient(spacesConfig);
const spacesService = createSpacesService(spacesClient, spacesConfig);
const functionsService = createFunctionsService(getFunctionsConfig(env));
const jobsService = createJobsService(repository, functionsService);
const dispatchService = createJobDispatchService(repository, functionsService);
const worker = createWorkerRuntime(repository, spacesService, jobsService, dispatchService, {
  allowedContentTypes: env.ALLOWED_CONTENT_TYPES,
  bucket: env.SPACES_BUCKET,
  pollPrefix: env.POLL_PREFIX ?? "incoming/",
  modelId: requireEnv(env.GRADIENT_MODEL_ID, "GRADIENT_MODEL_ID"),
  resultBucket: requireEnv(env.RESULT_BUCKET, "RESULT_BUCKET"),
  maxRetryAttempts: env.MAX_RETRY_ATTEMPTS ?? 3,
  reconcileBatchSize: env.RECONCILE_BATCH_SIZE ?? 25
});

let shouldStop = false;

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    shouldStop = true;
  });
}

try {
  while (!shouldStop) {
    const summary = await worker.runCycle();
    logger.info("worker_cycle_completed", summary);
    await delay(env.POLL_INTERVAL_MS);
  }
} finally {
  spacesClient.destroy();
  await pool.end();
}

function requireEnv<T>(value: T | null | undefined, key: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Missing required worker env: ${key}`);
  }

  return value;
}
