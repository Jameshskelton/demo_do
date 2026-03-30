import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";

import { DataType, newDb } from "pg-mem";

import { createApiServer } from "../apps/api/src/app.js";
import { createIngestJobRepository } from "../apps/api/src/services/db.js";
import { createJobsService } from "../apps/api/src/services/jobs.js";
import { createUploadsService } from "../apps/api/src/services/uploads.js";
import { applyMigrations } from "../packages/db/src/migrations.js";

const bucket = "mvp-ingest-dev";
const apiHost = "127.0.0.1";
let invocationCount = 0;
const objects = new Map<
  string,
  {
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
  const etag = `"${createHash("md5").update(body).digest("hex")}"`;

  objects.set(key, {
    etag,
    contentType: request.headers["content-type"]?.toString() ?? uploadDescriptor.contentType,
    sizeBytes: body.byteLength
  });
  uploadTokens.delete(token);

  response.statusCode = 200;
  response.setHeader("etag", etag);
  response.end();
});

await new Promise<void>((resolve) => {
  objectStoreServer.listen(0, apiHost, resolve);
});

const objectStoreAddress = objectStoreServer.address();

if (!objectStoreAddress || typeof objectStoreAddress === "string") {
  throw new Error("Expected object store server to expose a port.");
}

const objectStoreBaseUrl = `http://${apiHost}:${objectStoreAddress.port}`;

const repository = createIngestJobRepository(pool);
const functionsService = {
  async invokeProcessObjectAsync() {
    invocationCount += 1;
    return {
      activationId: "activation-upload-flow"
    };
  },

  async getActivationById() {
    return {
      kind: "pending" as const,
      responseBody: null
    };
  }
};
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
const uploadsServiceWithFunctions = createUploadsService(
  repository,
  spacesService,
  functionsService,
  {
  allowedContentTypes: ["text/plain", "text/markdown", "text/csv", "application/json"],
  maxUploadBytes: 1024,
  sourceBucket: bucket,
  resultBucket: bucket,
  modelId: "llama3.3-70b-instruct"
  }
);
const jobsService = createJobsService(repository, functionsService);

const apiServer = createApiServer({
  uploadsService: uploadsServiceWithFunctions,
  jobsService,
  repository
});

await new Promise<void>((resolve) => {
  apiServer.listen(0, apiHost, resolve);
});

const address = apiServer.address();

if (!address || typeof address === "string") {
  throw new Error("Expected API server to expose a port.");
}

const baseUrl = `http://${apiHost}:${address.port}`;
const healthResponse = await fetch(`${baseUrl}/healthz`);

if (!healthResponse.ok) {
  throw new Error(`Expected health endpoint to succeed, received ${healthResponse.status}.`);
}

const unsupportedResponse = await fetch(`${baseUrl}/v1/uploads`, {
  method: "POST",
  headers: {
    "content-type": "application/json"
  },
  body: JSON.stringify({
    filename: "notes.pdf",
    contentType: "application/pdf",
    sizeBytes: 22
  })
});

if (unsupportedResponse.status !== 415) {
  throw new Error(
    `Expected unsupported content type to return 415, received ${unsupportedResponse.status}.`
  );
}

const tooLargeResponse = await fetch(`${baseUrl}/v1/uploads`, {
  method: "POST",
  headers: {
    "content-type": "application/json"
  },
  body: JSON.stringify({
    filename: "large.txt",
    contentType: "text/plain",
    sizeBytes: 2048
  })
});

if (tooLargeResponse.status !== 413) {
  throw new Error(`Expected oversized upload to return 413, received ${tooLargeResponse.status}.`);
}

const createResponse = await fetch(`${baseUrl}/v1/uploads`, {
  method: "POST",
  headers: {
    "content-type": "application/json"
  },
  body: JSON.stringify({
    filename: "notes.txt",
    contentType: "text/plain",
    sizeBytes: 22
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

const uploadResponse = await fetch(created.uploadUrl, {
  method: "PUT",
  headers: created.uploadHeaders,
  body: "Hello from upload flow"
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
  throw new Error(`Expected upload completion to succeed, received ${completeResponse.status}.`);
}

const completed = (await completeResponse.json()) as {
  jobId: string;
  status: string;
  activationId: string;
};

const repeatCompleteResponse = await fetch(`${baseUrl}/v1/uploads/${created.jobId}/complete`, {
  method: "POST",
  headers: {
    "content-type": "application/json"
  },
  body: JSON.stringify({})
});

if (!repeatCompleteResponse.ok) {
  throw new Error(
    `Expected repeated upload completion to be idempotent, received ${repeatCompleteResponse.status}.`
  );
}

const repeatedComplete = (await repeatCompleteResponse.json()) as {
  activationId: string;
  status: string;
};

const fetched = await repository.getJobById(created.jobId);

if (!fetched) {
  throw new Error("Expected persisted job record after upload completion.");
}

if (fetched.status !== "queued") {
  throw new Error(`Expected queued job status, received ${fetched.status}.`);
}

if (fetched.functionActivationId !== "activation-upload-flow") {
  throw new Error("Expected upload flow verification to persist the activation ID.");
}

if (invocationCount !== 1) {
  throw new Error(`Expected upload completion to invoke the function once, received ${invocationCount}.`);
}

console.log("Upload flow verification succeeded.");
console.log(
  JSON.stringify(
    {
      created: {
        jobId: created.jobId,
        key: created.key
      },
      completed,
      repeatedComplete,
      fetched: {
        sourceEtag: fetched.sourceEtag,
        sourceSizeBytes: fetched.sourceSizeBytes,
        status: fetched.status,
        functionActivationId: fetched.functionActivationId
      }
    },
    null,
    2
  )
);

await new Promise<void>((resolve, reject) => {
  apiServer.close((error) => {
    if (error) {
      reject(error);
      return;
    }

    resolve();
  });
});

await pool.end();
await new Promise<void>((resolve, reject) => {
  objectStoreServer.close((error) => {
    if (error) {
      reject(error);
      return;
    }

    resolve();
  });
});
