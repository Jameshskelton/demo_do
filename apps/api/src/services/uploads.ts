import { extname } from "node:path";
import { randomUUID } from "node:crypto";

import type {
  CreateIngestJobInput,
  IngestJobRecord,
  UpdateIngestJobInput
} from "../../../../packages/shared/src/job-types.js";
import { createLogger } from "../../../../packages/shared/src/logger.js";
import { isAllowedContentType, normalizeContentType } from "../../../../packages/shared/src/upload-policy.js";
import { ApiRequestError } from "../lib/http.js";
import type { CreateIngestJobEventInput } from "../../../../packages/shared/src/job-types.js";
import { createJobDispatchService, type JobDispatchFunctionsService } from "./job-dispatch.js";
import type { PresignedUpload, SpacesObjectHead } from "./spaces.js";

export interface UploadSessionRequest {
  filename: string;
  contentType: string;
  sizeBytes: number;
}

export interface UploadCompletionRequest {
  etag?: string;
}

export interface UploadsRepository {
  createJob(input: CreateIngestJobInput): Promise<IngestJobRecord>;
  updateJob(jobId: string, updates: UpdateIngestJobInput): Promise<IngestJobRecord | null>;
  getJobById(jobId: string): Promise<IngestJobRecord | null>;
  getJobBySourceObject(
    sourceBucket: string,
    sourceKey: string,
    sourceEtag?: string | null
  ): Promise<IngestJobRecord | null>;
  createJobEvent(input: CreateIngestJobEventInput): Promise<unknown>;
}

export interface UploadsSpacesService {
  createPresignedUpload(key: string, contentType: string): Promise<PresignedUpload>;
  headObject(key: string): Promise<SpacesObjectHead | null>;
}

export interface UploadsServiceConfig {
  allowedContentTypes: readonly string[];
  maxUploadBytes: number;
  sourceBucket: string;
  resultBucket: string;
  modelId: string;
  resultPrefix?: string;
  now?: () => Date;
}

export function createUploadsService(
  repository: UploadsRepository,
  spaces: UploadsSpacesService,
  functions: JobDispatchFunctionsService,
  config: UploadsServiceConfig
) {
  const now = config.now ?? (() => new Date());
  const logger = createLogger("api.uploads");
  const dispatch = createJobDispatchService(repository, functions, {
    now,
    resultPrefix: config.resultPrefix
  });

  return {
    async createUploadSession(input: UploadSessionRequest) {
      validateUploadRequest(input, config.allowedContentTypes, config.maxUploadBytes);
      const draftJob = buildDraftJob(input, config);
      const job = await repository.createJob(draftJob);
      const upload = await spaces.createPresignedUpload(job.sourceKey, input.contentType);

      await repository.createJobEvent({
        jobId: job.id,
        eventType: "job.created",
        payload: {
          sourceKey: job.sourceKey,
          status: job.status
        }
      });

      logger.info("upload_session_created", {
        jobId: job.id,
        sourceKey: job.sourceKey,
        contentType: normalizeContentType(input.contentType),
        sizeBytes: input.sizeBytes
      });

      return {
        job,
        upload
      };
    },

    async completeUpload(jobId: string, input: UploadCompletionRequest) {
      const job = await repository.getJobById(jobId);

      if (!job) {
        return {
          kind: "not_found" as const
        };
      }

      if (job.status === "queued" || job.status === "processing" || job.status === "succeeded") {
        return {
          kind: "queued" as const,
          job,
          activationId: job.functionActivationId ?? ""
        };
      }

      const objectHead = await spaces.headObject(job.sourceKey);

      if (!objectHead) {
        return {
          kind: "object_missing" as const,
          job
        };
      }

      if (input.etag && objectHead.etag && !etagsMatch(input.etag, objectHead.etag)) {
        return {
          kind: "etag_mismatch" as const,
          job,
          objectHead
        };
      }

      const uploadedJob = await updateUploadedJobWithConflictRecovery(
        repository,
        dispatch,
        job,
        objectHead
      );

      if (!uploadedJob) {
        return {
          kind: "not_found" as const
        };
      }

      await repository.createJobEvent({
        jobId: uploadedJob.id,
        eventType: "job.uploaded",
        payload: {
          etag: objectHead.etag,
          sizeBytes: objectHead.sizeBytes
        }
      });

      const dispatchResult = await dispatch.dispatchJob(uploadedJob.id, {
        reason: "initial"
      });

      if (dispatchResult.kind === "not_found") {
        return {
          kind: "not_found" as const
        };
      }

      if (dispatchResult.kind === "invoke_failed") {
        logger.error("upload_dispatch_failed", {
          jobId,
          sourceKey: uploadedJob.sourceKey,
          message: dispatchResult.message
        });
        return {
          kind: "invoke_failed" as const,
          job: dispatchResult.job,
          message: dispatchResult.message
        };
      }

      logger.info("upload_queued", {
        jobId,
        sourceKey: dispatchResult.job.sourceKey,
        activationId: dispatchResult.activationId ?? null
      });

      return {
        kind: "queued" as const,
        job: dispatchResult.job,
        activationId: dispatchResult.activationId ?? uploadedJob.functionActivationId ?? ""
      };
    }
  };
}

async function updateUploadedJobWithConflictRecovery(
  repository: UploadsRepository,
  dispatch: ReturnType<typeof createJobDispatchService>,
  job: IngestJobRecord,
  objectHead: SpacesObjectHead
) {
  try {
    return await repository.updateJob(job.id, {
      sourceEtag: objectHead.etag,
      sourceContentType: objectHead.contentType ?? job.sourceContentType,
      sourceSizeBytes: objectHead.sizeBytes ?? job.sourceSizeBytes,
      status: "uploaded"
    });
  } catch (error) {
    if (!isSourceObjectConflict(error)) {
      throw error;
    }

    const existingJob = await repository.getJobBySourceObject(
      job.sourceBucket,
      job.sourceKey,
      objectHead.etag
    );

    if (!existingJob) {
      throw error;
    }

    if (existingJob.status === "uploaded") {
      const dispatchResult = await dispatch.dispatchJob(existingJob.id, {
        reason: "initial"
      });

      if (dispatchResult.kind === "queued") {
        return dispatchResult.job;
      }
    }

    return existingJob;
  }
}

function buildDraftJob(input: UploadSessionRequest, config: UploadsServiceConfig): CreateIngestJobInput {
  const jobId = randomUUID();

  return {
    id: jobId,
    sourceBucket: config.sourceBucket,
    sourceKey: buildUploadObjectKey(jobId, input.filename),
    sourceContentType: input.contentType,
    sourceSizeBytes: input.sizeBytes,
    status: "pending_upload",
    modelId: config.modelId,
    resultBucket: config.resultBucket
  };
}

function buildUploadObjectKey(jobId: string, filename: string) {
  const extension = normalizeExtension(extname(filename));
  return `incoming/${jobId}/original${extension}`;
}

function normalizeExtension(extension: string) {
  if (!extension) {
    return ".bin";
  }

  return extension.toLowerCase();
}

function etagsMatch(left: string, right: string) {
  return normalizeEtag(left) === normalizeEtag(right);
}

function normalizeEtag(etag: string) {
  return etag.replaceAll('"', "");
}

function isSourceObjectConflict(error: unknown) {
  if (typeof error !== "object" || error === null) {
    return false;
  }

  const candidate = error as {
    code?: string;
    constraint?: string;
    message?: string;
  };

  return (
    candidate.code === "23505" ||
    candidate.constraint === "ingest_jobs_source_object_uidx" ||
    candidate.message?.includes("ingest_jobs_source_object_uidx") === true
  );
}

function validateUploadRequest(
  input: UploadSessionRequest,
  allowedContentTypes: readonly string[],
  maxUploadBytes: number
) {
  const normalizedContentType = normalizeContentType(input.contentType);

  if (!isAllowedContentType(normalizedContentType, allowedContentTypes)) {
    throw new ApiRequestError(
      "Unsupported content type. This upload endpoint only accepts the configured allowlist.",
      {
        code: "UNSUPPORTED_CONTENT_TYPE",
        statusCode: 415,
        details: {
          contentType: normalizedContentType,
          allowedContentTypes
        }
      }
    );
  }

  if (input.sizeBytes > maxUploadBytes) {
    throw new ApiRequestError(`File is too large. Maximum allowed size is ${maxUploadBytes} bytes.`, {
      code: "FILE_TOO_LARGE",
      statusCode: 413,
      details: {
        sizeBytes: input.sizeBytes,
        maxUploadBytes
      }
    });
  }
}
