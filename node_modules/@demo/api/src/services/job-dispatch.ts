import type { ProcessObjectInput } from "../../../../packages/shared/src/function-contract.js";
import type {
  CreateIngestJobEventInput,
  IngestJobRecord,
  UpdateIngestJobInput
} from "../../../../packages/shared/src/job-types.js";
import { FunctionsRequestError } from "./functions.js";

export interface JobDispatchRepository {
  getJobById(jobId: string): Promise<IngestJobRecord | null>;
  updateJob(jobId: string, updates: UpdateIngestJobInput): Promise<IngestJobRecord | null>;
  createJobEvent(input: CreateIngestJobEventInput): Promise<unknown>;
}

export interface JobDispatchFunctionsService {
  invokeProcessObjectAsync(input: ProcessObjectInput): Promise<{
    activationId: string;
  }>;
}

export interface JobDispatchConfig {
  resultPrefix?: string;
  now?: () => Date;
}

export interface DispatchJobOptions {
  reason: "initial" | "retry" | "poller" | "reconcile";
  incrementAttemptCount?: boolean;
}

export function createJobDispatchService(
  repository: JobDispatchRepository,
  functions: JobDispatchFunctionsService,
  config: JobDispatchConfig = {}
) {
  const now = config.now ?? (() => new Date());
  const resultPrefix = config.resultPrefix ?? "results/";

  return {
    async dispatchJob(jobId: string, options: DispatchJobOptions) {
      const job = await repository.getJobById(jobId);

      if (!job) {
        return {
          kind: "not_found" as const
        };
      }

      if (isAlreadyInFlight(job)) {
        return {
          kind: "already_dispatched" as const,
          job,
          activationId: job.functionActivationId
        };
      }

      if (job.status === "succeeded") {
        return {
          kind: "already_completed" as const,
          job,
          activationId: job.functionActivationId
        };
      }

      try {
        const invocation = await functions.invokeProcessObjectAsync(
          buildProcessObjectInput(job, resultPrefix)
        );
        const queuedAt = now().toISOString();
        const nextAttemptCount =
          options.incrementAttemptCount === true ? job.attemptCount + 1 : job.attemptCount;
        const queuedJob = await repository.updateJob(jobId, {
          status: "queued",
          functionActivationId: invocation.activationId,
          queuedAt,
          completedAt: null,
          errorCode: null,
          errorMessage: null,
          responseSummary: null,
          attemptCount: nextAttemptCount
        });

        if (!queuedJob) {
          return {
            kind: "not_found" as const
          };
        }

        await repository.createJobEvent({
          jobId,
          eventType: options.reason === "retry" ? "job.retry_queued" : "job.queued",
          payload: {
            activationId: invocation.activationId,
            queuedAt,
            attemptCount: nextAttemptCount,
            reason: options.reason
          }
        });

        return {
          kind: "queued" as const,
          job: queuedJob,
          activationId: invocation.activationId
        };
      } catch (error) {
        const failure = normalizeInvocationFailure(error);
        const failedAt = now().toISOString();
        const failedJob = await repository.updateJob(jobId, {
          status: "failed",
          completedAt: failedAt,
          errorCode: failure.errorCode,
          errorMessage: failure.errorMessage,
          responseSummary: {
            retryable: failure.retryable,
            source: "functions_api",
            reason: options.reason
          }
        });

        await repository.createJobEvent({
          jobId,
          eventType: "job.invoke_failed",
          payload: {
            errorCode: failure.errorCode,
            errorMessage: failure.errorMessage,
            retryable: failure.retryable,
            reason: options.reason
          }
        });

        return {
          kind: "invoke_failed" as const,
          job: failedJob ?? job,
          message: failure.errorMessage,
          retryable: failure.retryable
        };
      }
    }
  };
}

function buildProcessObjectInput(job: IngestJobRecord, resultPrefix: string): ProcessObjectInput {
  return {
    job_id: job.id,
    bucket: job.sourceBucket,
    key: job.sourceKey,
    etag: job.sourceEtag ?? undefined,
    content_type: job.sourceContentType ?? undefined,
    model_id: job.modelId,
    result_bucket: job.resultBucket ?? job.sourceBucket,
    result_prefix: resultPrefix,
    output_schema_version: "v1"
  };
}

function isAlreadyInFlight(job: IngestJobRecord) {
  return (
    (job.status === "queued" || job.status === "processing") &&
    typeof job.functionActivationId === "string" &&
    job.functionActivationId.length > 0
  );
}

function normalizeInvocationFailure(error: unknown) {
  if (error instanceof FunctionsRequestError) {
    return {
      errorCode: error.code,
      errorMessage: error.message,
      retryable: error.retryable
    };
  }

  return {
    errorCode: "FUNCTION_INVOCATION_FAILED",
    errorMessage: error instanceof Error ? error.message : "Unknown function invocation error.",
    retryable: true
  };
}
