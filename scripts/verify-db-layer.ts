import { randomUUID } from "node:crypto";

import { DataType, newDb } from "pg-mem";

import { createIngestJobRepository } from "../apps/api/src/services/db.js";
import { applyMigrations } from "../packages/db/src/migrations.js";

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

const repository = createIngestJobRepository(pool);

const created = await repository.createJob({
  sourceBucket: "mvp-ingest-dev",
  sourceKey: "incoming/test-job/original.txt",
  sourceContentType: "text/plain",
  sourceSizeBytes: 128,
  modelId: "llama3.3-70b-instruct"
});

await repository.createJobEvent({
  jobId: created.id,
  eventType: "job.created",
  payload: {
    status: created.status
  }
});

const updated = await repository.updateJob(created.id, {
  status: "queued",
  functionActivationId: "activation-123",
  queuedAt: new Date("2026-03-30T12:00:00.000Z"),
  attemptCount: 1
});

const fetched = await repository.getJobById(created.id);

if (!updated) {
  throw new Error("Expected updateJob to return the updated record.");
}

if (!fetched) {
  throw new Error("Expected getJobById to return a record.");
}

if (fetched.status !== "queued") {
  throw new Error(`Expected queued status, received ${fetched.status}.`);
}

if (fetched.functionActivationId !== "activation-123") {
  throw new Error("Expected function activation ID to be persisted.");
}

if (fetched.attemptCount !== 1) {
  throw new Error(`Expected attemptCount to be 1, received ${fetched.attemptCount}.`);
}

console.log("DB layer verification succeeded.");
console.log(
  JSON.stringify(
    {
      created: {
        id: created.id,
        status: created.status
      },
      updated: {
        id: updated.id,
        status: updated.status,
        functionActivationId: updated.functionActivationId
      },
      fetched: {
        id: fetched.id,
        status: fetched.status,
        attemptCount: fetched.attemptCount
      }
    },
    null,
    2
  )
);

await pool.end();
