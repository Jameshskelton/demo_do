import type {
  CreateIngestJobInput,
  IngestJobRecord,
  UpdateIngestJobInput
} from "../../../packages/shared/src/job-types.js";
import { isAllowedContentType, normalizeContentType } from "../../../packages/shared/src/upload-policy.js";
import type { DispatchJobOptions } from "../../api/src/services/job-dispatch.js";
import type { ListedSpacesObject, SpacesObjectHead } from "../../api/src/services/spaces.js";

const retryBackoffMs = [30_000, 120_000, 600_000];

export interface WorkerRepository {
  createOrGetJob(
    input: CreateIngestJobInput
  ): Promise<{ job: IngestJobRecord; created: boolean }>;
  getLatestJobBySourceKey(sourceBucket: string, sourceKey: string): Promise<IngestJobRecord | null>;
  createJobEvent(input: {
    jobId: string;
    eventType: string;
    payload?: Record<string, unknown> | null;
  }): Promise<unknown>;
  updateJob(jobId: string, updates: UpdateIngestJobInput): Promise<IngestJobRecord | null>;
  listJobsByStatuses(
    statuses: readonly IngestJobRecord["status"][],
    limit?: number
  ): Promise<IngestJobRecord[]>;
}

export interface WorkerSpacesService {
  listObjects(prefix: string, maxKeys?: number): Promise<ListedSpacesObject[]>;
  headObject(key: string): Promise<SpacesObjectHead | null>;
}

export interface WorkerJobsService {
  getJobById(jobId: string): Promise<IngestJobRecord | null>;
}

export interface WorkerDispatchService {
  dispatchJob(
    jobId: string,
    options: DispatchJobOptions
  ): Promise<
    | { kind: "not_found" }
    | { kind: "invoke_failed"; job: IngestJobRecord; message: string; retryable: boolean }
    | { kind: "queued"; job: IngestJobRecord; activationId: string }
    | { kind: "already_dispatched"; job: IngestJobRecord; activationId: string | null }
    | { kind: "already_completed"; job: IngestJobRecord; activationId: string | null }
  >;
}

export interface WorkerRuntimeConfig {
  allowedContentTypes: readonly string[];
  bucket: string;
  pollPrefix: string;
  modelId: string;
  resultBucket: string;
  maxRetryAttempts: number;
  reconcileBatchSize: number;
  now?: () => Date;
}

export function createWorkerRuntime(
  repository: WorkerRepository,
  spaces: WorkerSpacesService,
  jobsService: WorkerJobsService,
  dispatchService: WorkerDispatchService,
  config: WorkerRuntimeConfig
) {
  const now = config.now ?? (() => new Date());

  return {
    async pollSpacesOnce() {
      const listedObjects = await spaces.listObjects(config.pollPrefix, config.reconcileBatchSize);
      let discovered = 0;
      let queued = 0;

      for (const object of listedObjects) {
        if (!shouldPollObject(object)) {
          continue;
        }

        const objectHead = await spaces.headObject(object.key);
        const sourceEtag = objectHead?.etag ?? object.etag ?? null;

        if (!sourceEtag) {
          continue;
        }

        const normalizedContentType = normalizeContentType(objectHead?.contentType ?? null);
        const existingByKey = await repository.getLatestJobBySourceKey(config.bucket, object.key);
        const created = existingByKey && isPendingUploadShell(existingByKey)
          ? await adoptPendingUpload(repository, existingByKey, {
              sourceEtag,
              sourceContentType: objectHead?.contentType ?? null,
              sourceSizeBytes: objectHead?.sizeBytes ?? object.sizeBytes ?? null
            })
          : await repository.createOrGetJob({
              sourceBucket: config.bucket,
              sourceKey: object.key,
              sourceEtag,
              sourceContentType: objectHead?.contentType ?? null,
              sourceSizeBytes: objectHead?.sizeBytes ?? object.sizeBytes ?? null,
              triggerSource: "worker_poll",
              status: "uploaded",
              modelId: config.modelId,
              resultBucket: config.resultBucket
            });

        if (!created.created) {
          continue;
        }

        discovered += 1;
        await repository.createJobEvent({
          jobId: created.job.id,
          eventType: "job.detected",
          payload: {
            sourceKey: created.job.sourceKey,
            sourceEtag: created.job.sourceEtag,
            triggerSource: created.job.triggerSource
          }
        });

        if (
          normalizedContentType &&
          !isAllowedContentType(normalizedContentType, config.allowedContentTypes)
        ) {
          await repository.updateJob(created.job.id, {
            status: "failed",
            completedAt: now().toISOString(),
            errorCode: "UNSUPPORTED_CONTENT_TYPE",
            errorMessage: `Unsupported content type: ${normalizedContentType}`,
            responseSummary: {
              retryable: false,
              source: "worker_poll",
              allowedContentTypes: config.allowedContentTypes
            }
          });
          await repository.createJobEvent({
            jobId: created.job.id,
            eventType: "job.rejected",
            payload: {
              reason: "unsupported_content_type",
              contentType: normalizedContentType
            }
          });
          continue;
        }

        const dispatchResult = await dispatchService.dispatchJob(created.job.id, {
          reason: "poller"
        });

        if (dispatchResult.kind === "queued") {
          queued += 1;
        }
      }

      return {
        scanned: listedObjects.length,
        discovered,
        queued
      };
    },

    async reconcileOnce() {
      const candidates = await repository.listJobsByStatuses(
        ["uploaded", "queued", "processing", "failed"],
        config.reconcileBatchSize
      );
      let reconciled = 0;
      let retried = 0;
      let queued = 0;

      for (const job of candidates) {
        if (job.status === "uploaded") {
          const dispatchResult = await dispatchService.dispatchJob(job.id, {
            reason: "reconcile"
          });

          if (dispatchResult.kind === "queued") {
            queued += 1;
          }

          continue;
        }

        if (job.status === "queued" || job.status === "processing") {
          await jobsService.getJobById(job.id);
          reconciled += 1;
          continue;
        }

        if (job.status === "failed" && shouldRetryJob(job, config.maxRetryAttempts, now())) {
          const dispatchResult = await dispatchService.dispatchJob(job.id, {
            reason: "retry",
            incrementAttemptCount: true
          });

          if (dispatchResult.kind === "queued") {
            retried += 1;
          }
        }
      }

      return {
        candidates: candidates.length,
        queued,
        reconciled,
        retried
      };
    },

    async runCycle() {
      const poll = await this.pollSpacesOnce();
      const reconcile = await this.reconcileOnce();

      return {
        poll,
        reconcile
      };
    }
  };
}

function shouldPollObject(object: ListedSpacesObject) {
  return !object.key.endsWith("/");
}

function isPendingUploadShell(job: IngestJobRecord) {
  return job.status === "pending_upload" && !job.sourceEtag;
}

async function adoptPendingUpload(
  repository: WorkerRepository,
  job: IngestJobRecord,
  source: {
    sourceEtag: string;
    sourceContentType: string | null;
    sourceSizeBytes: number | null;
  }
) {
  const updated = await repository.updateJob(job.id, {
    sourceEtag: source.sourceEtag,
    sourceContentType: source.sourceContentType,
    sourceSizeBytes: source.sourceSizeBytes,
    status: "uploaded"
  });

  if (!updated) {
    return {
      job,
      created: false
    };
  }

  return {
    job: updated,
    created: true
  };
}

function shouldRetryJob(job: IngestJobRecord, maxRetryAttempts: number, now: Date) {
  if (job.attemptCount >= maxRetryAttempts) {
    return false;
  }

  if (!isJobRetryable(job)) {
    return false;
  }

  if (!job.completedAt) {
    return true;
  }

  const completedAt = new Date(job.completedAt);

  if (Number.isNaN(completedAt.valueOf())) {
    return true;
  }

  return now.valueOf() - completedAt.valueOf() >= getRetryDelayMs(job.attemptCount);
}

function isJobRetryable(job: IngestJobRecord) {
  const retryable = job.responseSummary?.retryable;
  return retryable === true;
}

function getRetryDelayMs(attemptCount: number) {
  return retryBackoffMs[Math.min(attemptCount, retryBackoffMs.length - 1)];
}
