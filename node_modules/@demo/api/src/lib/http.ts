import type { IncomingMessage, ServerResponse } from "node:http";

import { z, type ZodType } from "zod";

export class ApiRequestError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly details: Record<string, unknown> | null;

  constructor(
    message: string,
    options: {
      code: string;
      statusCode: number;
      details?: Record<string, unknown> | null;
    }
  ) {
    super(message);
    this.name = "ApiRequestError";
    this.code = options.code;
    this.statusCode = options.statusCode;
    this.details = options.details ?? null;
  }
}

export async function readJsonBody<T>(
  request: IncomingMessage,
  schema: ZodType<T>
): Promise<T> {
  const chunks: Buffer[] = [];

  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  if (chunks.length === 0) {
    return schema.parse({});
  }

  const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  return schema.parse(parsed);
}

export function sendJson(response: ServerResponse, statusCode: number, body: unknown) {
  response.statusCode = statusCode;
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify(body));
}

export function sendNoContent(response: ServerResponse, statusCode = 204) {
  response.statusCode = statusCode;
  response.end();
}

export function isJsonContentType(request: IncomingMessage) {
  const contentType = request.headers["content-type"];

  if (!contentType) {
    return false;
  }

  return contentType.includes("application/json");
}

export function sendValidationError(response: ServerResponse, error: unknown) {
  if (error instanceof ApiRequestError) {
    sendJson(response, error.statusCode, {
      error: error.code,
      message: error.message,
      details: error.details
    });
    return true;
  }

  if (error instanceof z.ZodError) {
    sendJson(response, 400, {
      error: "INVALID_REQUEST",
      details: error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message
      }))
    });
    return true;
  }

  if (error instanceof SyntaxError) {
    sendJson(response, 400, {
      error: "INVALID_JSON",
      message: error.message
    });
    return true;
  }

  return false;
}
