import type { IncomingMessage, ServerResponse } from "node:http";

import { readJsonBody, sendJson, sendValidationError } from "../lib/http.js";
import { completeUploadSchema, createUploadSchema } from "../lib/validators.js";
import type { ReturnTypeOfCreateUploadsService } from "../types.js";

export const uploadsRoutes = {
  createUploadSession: "POST /v1/uploads",
  completeUpload: "POST /v1/uploads/:jobId/complete"
};

export async function handleCreateUploadSession(
  request: IncomingMessage,
  response: ServerResponse,
  uploadsService: ReturnTypeOfCreateUploadsService
) {
  try {
    const body = await readJsonBody(request, createUploadSchema);
    const result = await uploadsService.createUploadSession(body);

    sendJson(response, 201, {
      jobId: result.job.id,
      bucket: result.job.sourceBucket,
      key: result.job.sourceKey,
      uploadUrl: result.upload.uploadUrl,
      uploadHeaders: result.upload.headers,
      expiresInSeconds: result.upload.expiresInSeconds,
      status: result.job.status
    });
  } catch (error) {
    if (!sendValidationError(response, error)) {
      throw error;
    }
  }
}

export async function handleCompleteUploadSession(
  request: IncomingMessage,
  response: ServerResponse,
  uploadsService: ReturnTypeOfCreateUploadsService,
  jobId: string
) {
  try {
    const body = await readJsonBody(request, completeUploadSchema);
    const result = await uploadsService.completeUpload(jobId, body);

    if (result.kind === "not_found") {
      sendJson(response, 404, {
        error: "JOB_NOT_FOUND"
      });
      return;
    }

    if (result.kind === "object_missing") {
      sendJson(response, 409, {
        error: "SOURCE_OBJECT_NOT_FOUND",
        jobId
      });
      return;
    }

    if (result.kind === "etag_mismatch") {
      sendJson(response, 409, {
        error: "ETAG_MISMATCH",
        expectedEtag: result.objectHead.etag,
        jobId
      });
      return;
    }

    if (result.kind === "invoke_failed") {
      sendJson(response, 502, {
        error: "FUNCTION_INVOCATION_FAILED",
        jobId,
        message: result.message
      });
      return;
    }

    sendJson(response, 200, {
      jobId: result.job.id,
      status: result.job.status,
      activationId: result.activationId,
      bucket: result.job.sourceBucket,
      key: result.job.sourceKey
    });
  } catch (error) {
    if (!sendValidationError(response, error)) {
      throw error;
    }
  }
}
