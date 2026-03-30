import type { ServerResponse } from "node:http";

import { sendJson } from "../lib/http.js";
import type { ReturnTypeOfCreateJobsService } from "../types.js";

export const jobsRoutes = {
  getJob: "GET /v1/jobs/:jobId"
};

export async function handleGetJob(
  response: ServerResponse,
  jobsService: ReturnTypeOfCreateJobsService,
  jobId: string
) {
  const job = await jobsService.getJobById(jobId);

  if (!job) {
    sendJson(response, 404, {
      error: "JOB_NOT_FOUND"
    });
    return;
  }

  sendJson(response, 200, {
    jobId: job.id,
    status: job.status,
    modelId: job.modelId,
    activationId: job.functionActivationId,
    source: {
      bucket: job.sourceBucket,
      key: job.sourceKey,
      etag: job.sourceEtag
    },
    result: {
      bucket: job.resultBucket,
      key: job.resultKey,
      metaKey: job.resultMetaKey
    },
    error: {
      code: job.errorCode,
      message: job.errorMessage
    },
    attemptCount: job.attemptCount,
    responseSummary: job.responseSummary,
    timestamps: {
      queuedAt: job.queuedAt,
      processingStartedAt: job.processingStartedAt,
      completedAt: job.completedAt,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt
    }
  });
}
