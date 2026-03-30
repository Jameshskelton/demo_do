import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";

import { DataType, newDb } from "pg-mem";

import { createApiServer } from "../apps/api/src/app.js";
import { createIngestJobRepository } from "../apps/api/src/services/db.js";
import { createFunctionsService } from "../apps/api/src/services/functions.js";
import { createJobsService } from "../apps/api/src/services/jobs.js";
import { createUploadsService } from "../apps/api/src/services/uploads.js";
import { applyMigrations } from "../packages/db/src/migrations.js";
import { createProcessObjectHandler } from "../functions/ingest/packages/pipeline/process-object/index.js";

const bucket = "mvp-ingest-dev";
const apiHost = "127.0.0.1";
const objects = new Map<
  string,
  {
    body: Buffer;
    etag: string;
    contentType: string | null;
    sizeBytes: number;
  }
>();
const uploadTokens = new Map<
  string,
  {
    key: string;
    contentType: string;
  }
>();
const activations = new Map<
  string,
  {
    status: "running" | "success" | "failed";
    result?: unknown;
    errorMessage?: string;
  }
>();

const db = newDb({
  autoCreateForeignKeyIndices: true
});

db.public.registerFunction({
  name: "gen_random_uuid",
  returns: DataType.uuid,
  implementation: () => randomUUID()
});

const { Pool } = db.adapters.createPg();
const pool = new Pool();

await applyMigrations(pool, {
  transformSql(fileName, sql) {
    if (fileName !== "001_init.sql") {
      return sql;
    }

    return sql
      .replace("CREATE EXTENSION IF NOT EXISTS pgcrypto;\n\n", "")
      .replace(
        /DO \$\$[\s\S]*?\$\$;\n\n/,
        `CREATE TYPE ingest_job_status AS ENUM (
  'pending_upload',
  'uploaded',
  'queued',
  'processing',
  'succeeded',
  'failed'
);\n\n`
      );
  }
});

const objectStoreServer = createServer(async (request, response) => {
  const method = request.method ?? "GET";
  const url = new URL(request.url ?? "/", `http://${apiHost}`);

  if (method !== "PUT" || !url.pathname.startsWith("/upload/")) {
    response.statusCode = 404;
    response.end();
    return;
  }

  const token = url.searchParams.get("token");
  const encodedKey = url.pathname.slice("/upload/".length);
  const key = decodeURIComponent(encodedKey);

  if (!token || !uploadTokens.has(token)) {
    response.statusCode = 403;
    response.end();
    return;
  }

  const uploadDescriptor = uploadTokens.get(token);

  if (!uploadDescriptor || uploadDescriptor.key !== key) {
    response.statusCode = 403;
    response.end();
    return;
  }

  const chunks: Buffer[] = [];

  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  const body = Buffer.concat(chunks);
  const etag = createQuotedEtag(body);

  objects.set(key, {
    body,
    etag,
    contentType: request.headers["content-type"]?.toString() ?? uploadDescriptor.contentType,
    sizeBytes: body.byteLength
  });
  uploadTokens.delete(token);

  response.statusCode = 200;
  response.setHeader("etag", etag);
  response.end();
});

const gradientServer = createServer(async (request, response) => {
  const method = request.method ?? "GET";
  const url = new URL(request.url ?? "/", `http://${apiHost}`);

  if (method !== "POST" || url.pathname !== "/v1/chat/completions") {
    response.statusCode = 404;
    response.end();
    return;
  }

  const payload = await readJson(request);
  const userMessage = Array.isArray(payload.messages)
    ? payload.messages.find((message) => message?.role === "user")
    : null;
  const promptPayload =
    userMessage && typeof userMessage.content === "string"
      ? JSON.parse(userMessage.content)
      : null;
  const documentText =
    promptPayload && typeof promptPayload === "object"
      ? promptPayload.document?.text ?? ""
      : "";

  response.statusCode = 200;
  response.setHeader("content-type", "application/json");
  response.end(
    JSON.stringify({
      choices: [
        {
          message: {
            role: "assistant",
            content: JSON.stringify({
              title: "Uploaded Notes",
              summary: `Processed ${String(documentText).slice(0, 40)}`,
              keywords: ["notes", "gradient", "summary"],
              entities: [
                {
                  name: "DigitalOcean",
                  type: "provider"
                }
              ]
            })
          }
        }
      ],
      usage: {
        prompt_tokens: 111,
        completion_tokens: 77,
        total_tokens: 188
      }
    })
  );
});

await listen(objectStoreServer, apiHost);
await listen(gradientServer, apiHost);

const objectStoreAddress = objectStoreServer.address();
const gradientAddress = gradientServer.address();

if (!objectStoreAddress || typeof objectStoreAddress === "string") {
  throw new Error("Expected object store server to expose a port.");
}

if (!gradientAddress || typeof gradientAddress === "string") {
  throw new Error("Expected gradient server to expose a port.");
}

const objectStoreBaseUrl = `http://${apiHost}:${objectStoreAddress.port}`;
const gradientBaseUrl = `http://${apiHost}:${gradientAddress.port}/v1`;

const processObject = createProcessObjectHandler({
  env: {
    GRADIENT_API_STYLE: "chat_completions",
    GRADIENT_BASE_URL: gradientBaseUrl,
    GRADIENT_MODEL_ID: "llama3.3-70b-instruct",
    MAX_SOURCE_BYTES: 5242880,
    MAX_EXTRACT_CHARS: 100000,
    MODEL_ACCESS_KEY: "test-model-key"
  },
  storage: {
    async readObject(location: { bucket: string; key: string }) {
      const object = objects.get(location.key);

      if (!object) {
        throw new Error(`Object not found: ${location.bucket}/${location.key}`);
      }

      return object;
    },

    async writeJsonObject(location: { bucket: string; key: string }, value: unknown) {
      const body = Buffer.from(JSON.stringify(value, null, 2));

      objects.set(location.key, {
        body,
        etag: createQuotedEtag(body),
        contentType: "application/json",
        sizeBytes: body.byteLength
      });
    }
  },
  gradientClient: undefined,
  now: () => new Date("2026-03-30T18:15:00.000Z")
});

const functionsServer = createServer(async (request, response) => {
  const method = request.method ?? "GET";
  const url = new URL(request.url ?? "/", `http://${apiHost}`);

  if (method === "GET" && url.pathname.startsWith("/api/v1/namespaces/test/activations/")) {
    const activationId = url.pathname.slice("/api/v1/namespaces/test/activations/".length);
    const activation = activations.get(activationId);

    if (!activation || activation.status === "running") {
      response.statusCode = 404;
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({
          error: {
            description: "Activation record is not available yet."
          }
        })
      );
      return;
    }

    response.statusCode = 200;
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify(
        activation.status === "success"
          ? {
              activationId,
              statusCode: 0,
              response: {
                status: "success",
                statusCode: 0,
                success: true,
                result: activation.result ?? null
              }
            }
          : {
              activationId,
              statusCode: 1,
              response: {
                status: "application error",
                statusCode: 1,
                success: false,
                result: null,
                error: {
                  message: activation.errorMessage ?? "Unknown function error"
                }
              }
            }
      )
    );
    return;
  }

  if (
    method !== "POST" ||
    url.pathname !== "/api/v1/namespaces/test/actions/pipeline/process-object" ||
    url.searchParams.get("blocking") !== "false"
  ) {
    response.statusCode = 404;
    response.end();
    return;
  }

  const payload = await readJson(request);
  const activationId = randomUUID().replaceAll("-", "").slice(0, 32);

  activations.set(activationId, {
    status: "running"
  });

  void Promise.resolve()
    .then(async () => {
      const result = await processObject(payload);
      activations.set(activationId, {
        status: "success",
        result
      });
    })
    .catch((error: unknown) => {
      activations.set(activationId, {
        status: "failed",
        errorMessage: error instanceof Error ? error.message : "Unknown function error"
      });
    });

  response.statusCode = 200;
  response.setHeader("content-type", "application/json");
  response.end(
    JSON.stringify({
      activationId
    })
  );
});

await listen(functionsServer, apiHost);

const functionsAddress = functionsServer.address();

if (!functionsAddress || typeof functionsAddress === "string") {
  throw new Error("Expected functions server to expose a port.");
}

const repository = createIngestJobRepository(pool);
const spacesService = {
  async createPresignedUpload(key: string, contentType: string) {
    const token = randomUUID();
    uploadTokens.set(token, { key, contentType });

    return {
      uploadUrl: `${objectStoreBaseUrl}/upload/${encodeURIComponent(key)}?token=${token}`,
      headers: {
        "content-type": contentType
      },
      expiresInSeconds: 900
    };
  },

  async headObject(key: string) {
    const object = objects.get(key);

    if (!object) {
      return null;
    }

    return {
      etag: object.etag,
      contentType: object.contentType,
      sizeBytes: object.sizeBytes
    };
  }
};
const functionsService = createFunctionsService({
  baseUrl: `http://${apiHost}:${functionsAddress.port}/api/v1/namespaces/test/actions`,
  token: "test-token",
  actionName: "pipeline/process-object"
});
const jobsService = createJobsService(repository, functionsService);
const uploadsService = createUploadsService(repository, spacesService, functionsService, {
  allowedContentTypes: ["text/plain", "text/markdown", "text/csv", "application/json"],
  maxUploadBytes: 5242880,
  sourceBucket: bucket,
  resultBucket: bucket,
  modelId: "llama3.3-70b-instruct"
});

const apiServer = createApiServer({
  uploadsService,
  jobsService,
  repository
});

await listen(apiServer, apiHost);

const apiAddress = apiServer.address();

if (!apiAddress || typeof apiAddress === "string") {
  throw new Error("Expected API server to expose a port.");
}

const baseUrl = `http://${apiHost}:${apiAddress.port}`;
const createResponse = await fetch(`${baseUrl}/v1/uploads`, {
  method: "POST",
  headers: {
    "content-type": "application/json"
  },
  body: JSON.stringify({
    filename: "notes.txt",
    contentType: "text/plain",
    sizeBytes: 43
  })
});

if (!createResponse.ok) {
  throw new Error(`Expected upload session creation to succeed, received ${createResponse.status}.`);
}

const created = (await createResponse.json()) as {
  jobId: string;
  key: string;
  uploadUrl: string;
  uploadHeaders: Record<string, string>;
};

const uploadBody = "DigitalOcean Spaces plus Gradient works nicely.";
const uploadResponse = await fetch(created.uploadUrl, {
  method: "PUT",
  headers: created.uploadHeaders,
  body: uploadBody
});

if (!uploadResponse.ok) {
  throw new Error(`Expected upload to succeed, received ${uploadResponse.status}.`);
}

const completeResponse = await fetch(`${baseUrl}/v1/uploads/${created.jobId}/complete`, {
  method: "POST",
  headers: {
    "content-type": "application/json"
  },
  body: JSON.stringify({})
});

if (!completeResponse.ok) {
  throw new Error(
    `Expected upload completion with Gradient integration to succeed, received ${completeResponse.status}.`
  );
}

const completed = (await completeResponse.json()) as {
  jobId: string;
  status: string;
  activationId: string;
};

const polledJob = await waitForJobStatus(baseUrl, created.jobId, "succeeded");
const resultKey = `results/${created.jobId}/response.json`;
const resultObject = objects.get(resultKey) ?? null;

if (!resultObject) {
  throw new Error(`Expected ${resultKey} to be written by the Gradient-integrated function.`);
}

const resultPayload = JSON.parse(resultObject.body.toString("utf8")) as {
  title: string;
  summary: string;
  keywords: string[];
  entities: Array<{ name: string; type: string }>;
};

if (!resultPayload.summary.includes("DigitalOcean Spaces plus Gradient")) {
  throw new Error("Expected the model-generated summary to include uploaded content.");
}

const metaObject = objects.get(`results/${created.jobId}/meta.json`);

if (!metaObject) {
  throw new Error("Expected the function to write meta.json.");
}

const metaPayload = JSON.parse(metaObject.body.toString("utf8")) as {
  model_id: string;
  usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
};

const fetched = await repository.getJobById(created.jobId);

if (!fetched) {
  throw new Error("Expected persisted job record after function invocation.");
}

if (fetched.status !== "succeeded") {
  throw new Error(`Expected reconciled job status to be succeeded, received ${fetched.status}.`);
}

if (fetched.resultKey !== resultKey) {
  throw new Error(`Expected result key ${resultKey}, received ${fetched.resultKey}.`);
}

if (polledJob.activationId !== completed.activationId) {
  throw new Error("Expected polled job status to return the function activation ID.");
}

if (polledJob.result?.key !== resultKey) {
  throw new Error("Expected polled job status to include the persisted result key.");
}

console.log("Gradient integration verification succeeded.");
console.log(
  JSON.stringify(
    {
      created: {
        jobId: created.jobId,
        key: created.key
      },
      completed,
      polledJob,
      activation: activations.get(completed.activationId),
      result: {
        key: resultKey,
        title: resultPayload.title,
        summary: resultPayload.summary,
        keywords: resultPayload.keywords
      },
      meta: {
        modelId: metaPayload.model_id,
        usage: metaPayload.usage
      },
      fetched: {
        status: fetched.status,
        functionActivationId: fetched.functionActivationId
      }
    },
    null,
    2
  )
);

await closeServer(apiServer);
await closeServer(functionsServer);
await closeServer(gradientServer);
await closeServer(objectStoreServer);
await pool.end();

function createQuotedEtag(body: Buffer) {
  return `"${createHash("md5").update(body).digest("hex")}"`;
}

async function waitForJobStatus(baseUrl: string, jobId: string, expectedStatus: string) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const response = await fetch(`${baseUrl}/v1/jobs/${jobId}`);

    if (!response.ok) {
      throw new Error(`Expected GET /v1/jobs/${jobId} to succeed, received ${response.status}.`);
    }

    const payload = (await response.json()) as {
      status: string;
      activationId: string | null;
      result?: {
        key: string | null;
      };
    };

    if (payload.status === expectedStatus) {
      return payload;
    }

    await delay(25);
  }

  throw new Error(`Timed out waiting for job ${jobId} to reach status ${expectedStatus}.`);
}

async function readJson(request: import("node:http").IncomingMessage) {
  const chunks: Buffer[] = [];

  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  if (chunks.length === 0) {
    return {};
  }

  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
}

async function listen(server: import("node:http").Server, host: string) {
  await new Promise<void>((resolve) => {
    server.listen(0, host, resolve);
  });
}

async function closeServer(server: import("node:http").Server) {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }

      resolve();
    });
  });
}
