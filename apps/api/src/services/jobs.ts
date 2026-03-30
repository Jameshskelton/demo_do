import type {
  ProcessObjectFailure,
  ProcessObjectResult,
  ProcessObjectSuccess
} from "../../../../packages/shared/src/function-contract.js";
import type {
  CreateIngestJobEventInput,
  IngestJobRecord,
  UpdateIngestJobInput
} from "../../../../packages/shared/src/job-types.js";
import { createLogger } from "../../../../packages/shared/src/logger.js";
import { FunctionsRequestError, type ActivationLookupResult } from "./functions.js";

export interface JobsRepository {
  getJobById(jobId: string): Promise<IngestJobRecord | null>;
  updateJob(jobId: string, updates: UpdateIngestJobInput): Promise<IngestJobRecord | null>;
  createJobEvent(input: CreateIngestJobEventInput): Promise<unknown>;
}

export interface JobsFunctionsService {
  getActivationById<Result = unknown>(activationId: string): Promise<ActivationLookupResult<Result>>;
}

export interface JobsServiceConfig {
  now?: () => Date;
}

export function createJobsService(
  repository: JobsRepository,
  functions: JobsFunctionsService,
  config: JobsServiceConfig = {}
) {
  const now = config.now ?? (() => new Date());
  const logger = createLogger("api.jobs");

  return {
    async getJobById(jobId: string) {
      const job = await repository.getJobById(jobId);

      if (!job) {
        return null;
      }

      if (!shouldReconcile(job)) {
        return job;
      }

      return reconcileJob(job, repository, functions, now, logger);
    }
  };
}

function shouldReconcile(job: IngestJobRecord) {
  return (
    ["queued", "processing"].includes(job.status) &&
    typeof job.functionActivationId === "string" &&
    job.functionActivationId.length > 0
  );
}

async function reconcileJob(
  job: IngestJobRecord,
  repository: JobsRepository,
  functions: JobsFunctionsService,
  now: () => Date,
  logger: ReturnType<typeof createLogger>
) {
  let activationLookup: ActivationLookupResult<ProcessObjectResult>;

  try {
    activationLookup = await functions.getActivationById<ProcessObjectResult>(
      job.functionActivationId as string
    );
  } catch (error) {
    if (error instanceof FunctionsRequestError && error.retryable) {
      logger.warn("job_reconcile_deferred", {
        jobId: job.id,
        activationId: job.functionActivationId,
        code: error.code,
        statusCode: error.statusCode
      });
      return job;
    }

    throw error;
  }

  if (activationLookup.kind === "pending") {
    return job;
  }

  const processResult = activationLookup.record.response?.result;

  if (isProcessObjectSuccess(processResult)) {
    const completedAt = now().toISOString();
    const updatedJob = await repository.updateJob(job.id, {
      status: "succeeded",
      processingStartedAt: job.processingStartedAt ?? job.queuedAt ?? completedAt,
      completedAt,
      resultBucket: job.resultBucket ?? job.sourceBucket,
      resultKey: processResult.result_key,
      resultMetaKey: processResult.result_meta_key,
      responseSummary: buildSuccessSummary(processResult),
      errorCode: null,
      errorMessage: null
    });

    await repository.createJobEvent({
      jobId: job.id,
      eventType: "job.succeeded",
      payload: {
        activationId: job.functionActivationId,
        resultKey: processResult.result_key,
        resultMetaKey: processResult.result_meta_key,
        usage: processResult.usage ?? null
      }
    });

    logger.info("job_succeeded", {
      jobId: job.id,
      activationId: job.functionActivationId,
      resultKey: processResult.result_key
    });

    return updatedJob ?? job;
  }

  const failure = isProcessObjectFailure(processResult)
    ? processResult
    : buildGenericFailure(job, activationLookup);
  const completedAt = now().toISOString();
  const updatedJob = await repository.updateJob(job.id, {
    status: "failed",
    processingStartedAt: job.processingStartedAt ?? job.queuedAt ?? completedAt,
    completedAt,
    resultKey: null,
    resultMetaKey: null,
    responseSummary: buildFailureSummary(job, failure),
    errorCode: failure.error_code,
    errorMessage: failure.error_message
  });

  await repository.createJobEvent({
    jobId: job.id,
    eventType: "job.failed",
    payload: {
      activationId: job.functionActivationId,
      errorCode: failure.error_code,
      errorMessage: failure.error_message,
      retryable: failure.retryable
    }
  });

  logger.warn("job_failed", {
    jobId: job.id,
    activationId: job.functionActivationId,
    errorCode: failure.error_code,
    retryable: failure.retryable
  });

  return updatedJob ?? job;
}

function buildSuccessSummary(result: ProcessObjectSuccess) {
  return {
    status: result.status,
    modelId: result.model_id,
    usage: result.usage ?? null
  };
}

function buildFailureSummary(job: IngestJobRecord, result: ProcessObjectFailure) {
  return {
    status: result.status,
    retryable: result.retryable,
    attemptCount: job.attemptCount,
    details: result.details ?? null
  };
}

function buildGenericFailure(
  job: IngestJobRecord,
  activationLookup: Extract<ActivationLookupResult<ProcessObjectResult>, { kind: "complete" }>
): ProcessObjectFailure {
  const activationStatus = activationLookup.record.response?.status ?? "unknown";
  const statusCode =
    activationLookup.record.response?.statusCode ?? activationLookup.record.statusCode;

  return {
    ok: false,
    job_id: job.id,
    status: "failed",
    error_code: "FUNCTION_ACTIVATION_FAILED",
    error_message:
      statusCode === null
        ? `Function activation ${job.functionActivationId} completed with status ${activationStatus}.`
        : `Function activation ${job.functionActivationId} completed with status ${activationStatus} (${statusCode}).`,
    retryable: statusCode === null || statusCode >= 500,
    details: {
      activationStatus,
      statusCode
    }
  };
}

function isProcessObjectSuccess(value: unknown): value is ProcessObjectSuccess {
  return (
    isRecord(value) &&
    value.ok === true &&
    value.status === "succeeded" &&
    typeof value.job_id === "string" &&
    typeof value.model_id === "string" &&
    typeof value.result_key === "string" &&
    typeof value.result_meta_key === "string"
  );
}

function isProcessObjectFailure(value: unknown): value is ProcessObjectFailure {
  return (
    isRecord(value) &&
    value.ok === false &&
    value.status === "failed" &&
    typeof value.job_id === "string" &&
    typeof value.error_code === "string" &&
    typeof value.error_message === "string" &&
    typeof value.retryable === "boolean"
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
