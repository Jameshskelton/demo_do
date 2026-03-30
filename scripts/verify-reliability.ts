import { randomUUID } from "node:crypto";

import { DataType, newDb } from "pg-mem";

import { createIngestJobRepository } from "../apps/api/src/services/db.js";
import { createJobDispatchService } from "../apps/api/src/services/job-dispatch.js";
import { createJobsService } from "../apps/api/src/services/jobs.js";
import { createWorkerRuntime } from "../apps/worker/src/runtime.js";
import { applyMigrations } from "../packages/db/src/migrations.js";
import type { ProcessObjectResult } from "../packages/shared/src/function-contract.js";

const bucket = "mvp-ingest-dev";
const sourceKey = "incoming/external/report.txt";
const modelId = "llama3.3-70b-instruct";
const objects = new Map<
  string,
  {
    etag: string;
    contentType: string | null;
    sizeBytes: number;
    body?: Buffer;
  }
>();
const activations = new Map<
  string,
  {
    result: ProcessObjectResult;
    statusCode: number;
    status: string;
    success: boolean;
  }
>();
const invocationCounts = new Map<string, number>();

let currentTime = new Date("2026-03-30T19:00:00.000Z");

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

objects.set(sourceKey, {
  etag: '"external-etag-1"',
  contentType: "text/plain",
  sizeBytes: 28,
  body: Buffer.from("External upload for worker flow")
});

const repository = createIngestJobRepository(pool);
const functionsService = {
  async invokeProcessObjectAsync(input: {
    job_id: string;
    result_bucket: string;
    result_prefix: string;
  }) {
    const attempt = (invocationCounts.get(input.job_id) ?? 0) + 1;
    invocationCounts.set(input.job_id, attempt);

    const activationId = `${input.job_id}-attempt-${attempt}`;

    if (attempt === 1) {
      activations.set(activationId, {
        statusCode: 503,
        status: "application error",
        success: false,
        result: {
          ok: false,
          job_id: input.job_id,
          status: "failed",
          error_code: "GRADIENT_HTTP_503",
          error_message: "Gradient inference failed with status 503: upstream unavailable",
          retryable: true,
          details: {
            statusCode: 503
          }
        }
      });
    } else {
      const resultKey = `${input.result_prefix}${input.job_id}/response.json`;
      const metaKey = `${input.result_prefix}${input.job_id}/meta.json`;
      objects.set(resultKey, {
        etag: `"result-${attempt}"`,
        contentType: "application/json",
        sizeBytes: 124,
        body: Buffer.from(
          JSON.stringify({
            title: "Recovered",
            summary: "Recovered after retry",
            keywords: ["recovered"],
            entities: []
          })
        )
      });
      objects.set(metaKey, {
        etag: `"meta-${attempt}"`,
        contentType: "application/json",
        sizeBytes: 64,
        body: Buffer.from(JSON.stringify({ model_id: modelId }))
      });
      activations.set(activationId, {
        statusCode: 0,
        status: "success",
        success: true,
        result: {
          ok: true,
          job_id: input.job_id,
          status: "succeeded",
          model_id: modelId,
          result_key: resultKey,
          result_meta_key: metaKey
        }
      });
    }

    return {
      activationId
    };
  },

  async getActivationById<Result = unknown>(activationId: string) {
    const activation = activations.get(activationId);

    if (!activation) {
      return {
        kind: "pending" as const,
        responseBody: null
      };
    }

    return {
      kind: "complete" as const,
      responseBody: activation.result,
      record: {
        activationId,
        statusCode: activation.statusCode,
        response: {
          status: activation.status,
          statusCode: activation.statusCode,
          success: activation.success,
          result: activation.result as Result
        }
      }
    };
  }
};
const spacesService = {
  async listObjects(prefix: string) {
    return [...objects.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, object]) => ({
        key,
        etag: object.etag,
        sizeBytes: object.sizeBytes
      }));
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
const jobsService = createJobsService(repository, functionsService, {
  now: () => new Date(currentTime)
});
const dispatchService = createJobDispatchService(repository, functionsService, {
  now: () => new Date(currentTime)
});
const worker = createWorkerRuntime(repository, spacesService, jobsService, dispatchService, {
  allowedContentTypes: ["text/plain", "text/markdown", "text/csv", "application/json"],
  bucket,
  pollPrefix: "incoming/",
  modelId,
  resultBucket: bucket,
  maxRetryAttempts: 3,
  reconcileBatchSize: 25,
  now: () => new Date(currentTime)
});

const firstCycle = await worker.runCycle();
const discoveredJob = await repository.getJobBySourceObject(bucket, sourceKey, '"external-etag-1"');

if (!discoveredJob) {
  throw new Error("Expected worker polling to create a job for the external object.");
}

if (firstCycle.poll.discovered !== 1) {
  throw new Error(`Expected one discovered object on first cycle, received ${firstCycle.poll.discovered}.`);
}

const afterFailure = await repository.getJobById(discoveredJob.id);

if (!afterFailure || afterFailure.status !== "failed") {
  throw new Error(`Expected first cycle to end in failed status, received ${afterFailure?.status}.`);
}

if (afterFailure.responseSummary?.retryable !== true) {
  throw new Error("Expected transient failure to be marked retryable.");
}

const secondPoll = await worker.pollSpacesOnce();

if (secondPoll.discovered !== 0) {
  throw new Error("Expected duplicate poll of the same object to be idempotent.");
}

const allJobs = await repository.listJobsByStatuses(
  ["pending_upload", "uploaded", "queued", "processing", "succeeded", "failed"],
  10
);

if (allJobs.length !== 1) {
  throw new Error(`Expected exactly one job row for the duplicate object, received ${allJobs.length}.`);
}

const apiShellKey = `incoming/${randomUUID()}/original.txt`;
objects.set(apiShellKey, {
  etag: '"api-shell-etag-1"',
  contentType: "text/plain",
  sizeBytes: 32,
  body: Buffer.from("API-created upload shell adoption")
});

const pendingShell = await repository.createJob({
  sourceBucket: bucket,
  sourceKey: apiShellKey,
  sourceContentType: "text/plain",
  sourceSizeBytes: 32,
  status: "pending_upload",
  modelId,
  resultBucket: bucket
});

const adoptionPoll = await worker.pollSpacesOnce();
const adoptedJob = await repository.getJobBySourceObject(bucket, apiShellKey, '"api-shell-etag-1"');
const jobsAfterAdoption = await repository.listJobsByStatuses(
  ["pending_upload", "uploaded", "queued", "processing", "succeeded", "failed"],
  20
);
const adoptionMatches = jobsAfterAdoption.filter((job) => job.sourceKey === apiShellKey);

if (!adoptedJob) {
  throw new Error("Expected worker polling to adopt the pending upload shell.");
}

if (adoptedJob.id !== pendingShell.id) {
  throw new Error("Expected worker polling to reuse the pending upload job instead of creating a duplicate.");
}

if (adoptionMatches.length !== 1) {
  throw new Error(`Expected exactly one job row after adopting the pending upload shell, received ${adoptionMatches.length}.`);
}

if (adoptedJob.status !== "queued") {
  throw new Error(`Expected adopted pending upload to be queued, received ${adoptedJob.status}.`);
}

currentTime = new Date(currentTime.valueOf() + 29_000);
const beforeBackoff = await worker.reconcileOnce();

if (beforeBackoff.retried !== 0) {
  throw new Error("Expected retry backoff to prevent a retry before 30 seconds.");
}

currentTime = new Date(currentTime.valueOf() + 1_000);
const retryCycle = await worker.reconcileOnce();

if (retryCycle.retried !== 1) {
  throw new Error(`Expected one retry dispatch after backoff, received ${retryCycle.retried}.`);
}

const afterRetryQueued = await repository.getJobById(discoveredJob.id);

if (!afterRetryQueued || afterRetryQueued.status !== "queued" || afterRetryQueued.attemptCount !== 1) {
  throw new Error(
    `Expected retried job to be queued with attemptCount=1, received status=${afterRetryQueued?.status} attemptCount=${afterRetryQueued?.attemptCount}.`
  );
}

const completionCycle = await worker.reconcileOnce();
const finalJob = await repository.getJobById(discoveredJob.id);

if (!finalJob || finalJob.status !== "succeeded") {
  throw new Error(`Expected final job status succeeded, received ${finalJob?.status}.`);
}

if (invocationCounts.get(discoveredJob.id) !== 2) {
  throw new Error("Expected the worker to invoke the function exactly twice.");
}

if (typeof finalJob.resultKey !== "string" || !objects.has(finalJob.resultKey)) {
  throw new Error("Expected retried success to persist a result object.");
}

console.log("Reliability verification succeeded.");
console.log(
  JSON.stringify(
    {
      firstCycle,
      secondPoll,
      adoptionPoll,
      beforeBackoff,
      retryCycle,
      completionCycle,
      finalJob: {
        id: finalJob.id,
        status: finalJob.status,
        attemptCount: finalJob.attemptCount,
        resultKey: finalJob.resultKey,
        responseSummary: finalJob.responseSummary
      }
    },
    null,
    2
  )
);

await pool.end();
