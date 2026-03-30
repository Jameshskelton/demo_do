import { createServer } from "node:http";

import { createLogger } from "../../../packages/shared/src/logger.js";
import { handleGetJob } from "./routes/jobs.js";
import {
  handleCompleteUploadSession,
  handleCreateUploadSession
} from "./routes/uploads.js";
import type { UploadsRepository } from "./services/uploads.js";
import type { ReturnTypeOfCreateJobsService, ReturnTypeOfCreateUploadsService } from "./types.js";

export interface ApiAppDependencies {
  uploadsService: ReturnTypeOfCreateUploadsService;
  jobsService: ReturnTypeOfCreateJobsService;
  repository: UploadsRepository;
}

export function createApiServer(dependencies: ApiAppDependencies) {
  const logger = createLogger("api.server");

  return createServer(async (request, response) => {
    try {
      const method = request.method ?? "GET";
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      const completeMatch = url.pathname.match(/^\/v1\/uploads\/([^/]+)\/complete$/);
      const jobMatch = url.pathname.match(/^\/v1\/jobs\/([^/]+)$/);

      if (method === "GET" && url.pathname === "/healthz") {
        response.statusCode = 200;
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ status: "ok" }));
        return;
      }

      if (method === "POST" && url.pathname === "/v1/uploads") {
        await handleCreateUploadSession(request, response, dependencies.uploadsService);
        return;
      }

      if (method === "POST" && completeMatch) {
        await handleCompleteUploadSession(
          request,
          response,
          dependencies.uploadsService,
          completeMatch[1]
        );
        return;
      }

      if (method === "GET" && jobMatch) {
        await handleGetJob(response, dependencies.jobsService, jobMatch[1]);
        return;
      }

      response.statusCode = 404;
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ error: "NOT_FOUND" }));
    } catch (error) {
      logger.error("request_failed", {
        method: request.method ?? "GET",
        path: request.url ?? "/",
        message: error instanceof Error ? error.message : "Unknown error"
      });
      response.statusCode = 500;
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({
          error: "INTERNAL_SERVER_ERROR",
          message: error instanceof Error ? error.message : "Unknown error"
        })
      );
    }
  });
}
