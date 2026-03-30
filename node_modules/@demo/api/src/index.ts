import { fileURLToPath } from "node:url";

import { getApiEnv } from "./lib/env.js";
import { createDbPool, createIngestJobRepository, getDbConfig } from "./services/db.js";
import { createFunctionsService, getFunctionsConfig } from "./services/functions.js";
import { createJobsService } from "./services/jobs.js";
import {
  createSpacesClient,
  createSpacesService,
  getSpacesConfig
} from "./services/spaces.js";
import { createUploadsService } from "./services/uploads.js";

export function validateApiConfig() {
  const env = getApiEnv();

  return {
    env,
    db: getDbConfig(env),
    spaces: getSpacesConfig(env),
    functions: getFunctionsConfig(env)
  };
}

export function createApiDependencies() {
  const config = validateApiConfig();
  const pool = createDbPool(config.db);
  const repository = createIngestJobRepository(pool);
  const spacesClient = createSpacesClient(config.spaces);
  const spacesService = createSpacesService(spacesClient, config.spaces);
  const functionsService = createFunctionsService(config.functions);
  const jobsService = createJobsService(repository, functionsService);
  const uploadsService = createUploadsService(repository, spacesService, functionsService, {
    allowedContentTypes: config.env.ALLOWED_CONTENT_TYPES,
    maxUploadBytes: config.env.MAX_UPLOAD_BYTES,
    sourceBucket: config.spaces.bucket,
    resultBucket: config.env.RESULT_BUCKET,
    modelId: config.env.GRADIENT_MODEL_ID
  });

  return {
    config,
    pool,
    repository,
    spacesClient,
    spacesService,
    functionsService,
    jobsService,
    uploadsService
  };
}

const isDirectExecution = process.argv[1] === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  const config = validateApiConfig();

  console.log("API config validation succeeded.");
  console.log(
    JSON.stringify(
      {
        databaseUrl: config.db.databaseUrl,
        allowedContentTypes: config.env.ALLOWED_CONTENT_TYPES,
        spacesBucket: config.spaces.bucket,
        spacesEndpoint: config.spaces.endpoint,
        functionsActionName: config.functions.actionName,
        gradientModelId: config.env.GRADIENT_MODEL_ID,
        maxUploadBytes: config.env.MAX_UPLOAD_BYTES
      },
      null,
      2
    )
  );
}
