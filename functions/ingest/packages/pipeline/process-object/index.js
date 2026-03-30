import { createGradientClient } from "./helpers/gradient.js";
import { buildPromptPayload } from "./helpers/prompt.js";
import { toProcessObjectFailure, PipelineError } from "./helpers/errors.js";
import { normalizeText } from "./helpers/extract.js";
import { loadFunctionEnv } from "./helpers/env.js";
import { createLogger } from "./helpers/logger.js";
import { buildMetaPayload, buildResultKeys } from "./helpers/results.js";
import {
  buildSpacesObjectLocation,
  createSpacesClient,
  createSpacesStorage
} from "./helpers/spaces.js";
import {
  assertSupportedContentType,
  parseStructuredSummary
} from "./helpers/validate.js";

export function createProcessObjectHandler({
  env,
  storage,
  gradientClient,
  now = () => new Date()
}) {
  const inferenceClient = gradientClient ?? createGradientClient(env);
  const logger = createLogger("function.process-object");

  return async function processObject(args) {
    const input = validateInput(args);

    try {
      logger.info("function_started", {
        jobId: input.job_id,
        bucket: input.bucket,
        key: input.key,
        modelId: input.model_id
      });

      const sourceLocation = buildSpacesObjectLocation(input.bucket, input.key);
      const resultKeys = buildResultKeys(input.job_id, input.result_prefix);
      const sourceObject = await storage.readObject(sourceLocation);
      const contentType = sourceObject.contentType ?? input.content_type ?? null;

      assertSupportedContentType(
        contentType,
        new Set(
          Array.isArray(env.ALLOWED_CONTENT_TYPES)
            ? env.ALLOWED_CONTENT_TYPES
            : ["text/plain", "text/markdown", "text/csv", "application/json"]
        )
      );

      const truncatedBody = sourceObject.body.subarray(0, env.MAX_SOURCE_BYTES);
      const normalizedText = normalizeText(truncatedBody);
      const documentText = normalizedText.slice(0, env.MAX_EXTRACT_CHARS);
      const processedAt = now().toISOString();
      const promptPayload = buildPromptPayload({
        input,
        contentType,
        documentText
      });
      const inference = await inferenceClient.generateStructuredSummary(promptPayload, {
        modelId: input.model_id
      });
      const validatedOutput = parseStructuredSummary(inference.content);

      const metaPayload = buildMetaPayload({
        input,
        sourceObject,
        promptPayload,
        processedAt,
        usage: inference.usage,
        rawModelOutput: inference.content,
        gradientMode: inference.mode
      });

      await storage.writeJsonObject(
        buildSpacesObjectLocation(input.result_bucket, resultKeys.responseKey),
        validatedOutput
      );
      await storage.writeJsonObject(
        buildSpacesObjectLocation(input.result_bucket, resultKeys.metaKey),
        metaPayload
      );

      logger.info("function_succeeded", {
        jobId: input.job_id,
        resultKey: resultKeys.responseKey,
        resultMetaKey: resultKeys.metaKey
      });

      return {
        ok: true,
        job_id: input.job_id,
        status: "succeeded",
        model_id: input.model_id,
        result_key: resultKeys.responseKey,
        result_meta_key: resultKeys.metaKey
      };
    } catch (error) {
      const failure = toProcessObjectFailure(input.job_id, classifyPipelineError(error));
      logger.error("function_failed", {
        jobId: input.job_id,
        errorCode: failure.error_code,
        retryable: failure.retryable
      });
      return failure;
    }
  };
}

export async function main(args) {
  const env = loadFunctionEnv();
  const spacesClient = createSpacesClient(env);
  const storage = createSpacesStorage(spacesClient);
  const gradientClient = createGradientClient(env);

  try {
    const handler = createProcessObjectHandler({
      env,
      storage,
      gradientClient
    });

    return await handler(args);
  } finally {
    spacesClient.destroy();
  }
}

function validateInput(args) {
  const required = [
    "job_id",
    "bucket",
    "key",
    "model_id",
    "result_bucket",
    "result_prefix",
    "output_schema_version"
  ];

  for (const field of required) {
    if (!args[field] || typeof args[field] !== "string") {
      throw new PipelineError(`Missing or invalid required field: ${field}`, {
        code: "INVALID_INPUT",
        retryable: false,
        details: {
          field
        }
      });
    }
  }

  if (args.output_schema_version !== "v1") {
    throw new PipelineError(`Unsupported output schema version: ${args.output_schema_version}`, {
      code: "INVALID_INPUT",
      retryable: false,
      details: {
        output_schema_version: args.output_schema_version
      }
    });
  }

  return {
    job_id: args.job_id,
    bucket: args.bucket,
    key: args.key,
    etag: typeof args.etag === "string" ? args.etag : undefined,
    content_type: typeof args.content_type === "string" ? args.content_type : undefined,
    model_id: args.model_id,
    result_bucket: args.result_bucket,
    result_prefix: args.result_prefix,
    output_schema_version: args.output_schema_version
  };
}

function classifyPipelineError(error) {
  if (error instanceof PipelineError) {
    return error;
  }

  if (isMissingSourceObjectError(error)) {
    return new PipelineError(error instanceof Error ? error.message : "Source object not found.", {
      code: "SOURCE_OBJECT_NOT_FOUND",
      retryable: false
    });
  }

  return new PipelineError(error instanceof Error ? error.message : "Unknown pipeline error.", {
    code: "PIPELINE_INTERNAL_ERROR",
    retryable: true
  });
}

function isMissingSourceObjectError(error) {
  return error instanceof Error && /Object not found/i.test(error.message);
}
