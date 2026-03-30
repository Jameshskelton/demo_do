import { randomUUID } from "node:crypto";

import { Pool, type QueryResult, type QueryResultRow } from "pg";

import type { ApiEnv, WorkerEnv } from "../../../../packages/shared/src/env.js";
import type {
  CreateIngestJobEventInput,
  CreateIngestJobInput,
  IngestJobEventRecord,
  IngestJobRecord,
  UpdateIngestJobInput
} from "../../../../packages/shared/src/job-types.js";

export interface DbConfig {
  databaseUrl: string;
}

export interface DbQueryable {
  query<Row extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: readonly unknown[]
  ): Promise<QueryResult<Row>>;
}

interface IngestJobRow extends QueryResultRow {
  id: string;
  source_bucket: string;
  source_key: string;
  source_etag: string | null;
  source_content_type: string | null;
  source_size_bytes: number | string | null;
  trigger_source: string;
  status: IngestJobRecord["status"];
  model_id: string;
  function_activation_id: string | null;
  prompt_payload: Record<string, unknown> | null;
  result_bucket: string | null;
  result_key: string | null;
  result_meta_key: string | null;
  response_summary: Record<string, unknown> | null;
  error_code: string | null;
  error_message: string | null;
  attempt_count: number;
  queued_at: Date | string | null;
  processing_started_at: Date | string | null;
  completed_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface IngestJobEventRow extends QueryResultRow {
  id: number;
  job_id: string;
  event_type: string;
  payload: Record<string, unknown> | null;
  created_at: Date | string;
}

const insertJobSql = `
  INSERT INTO ingest_jobs (
    id,
    source_bucket,
    source_key,
    source_etag,
    source_content_type,
    source_size_bytes,
    trigger_source,
    status,
    model_id,
    prompt_payload,
    result_bucket
  ) VALUES (
    $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11
  )
  RETURNING *
`;

const selectJobByIdSql = `
  SELECT *
  FROM ingest_jobs
  WHERE id = $1
  LIMIT 1
`;

const selectJobBySourceObjectSql = `
  SELECT *
  FROM ingest_jobs
  WHERE source_bucket = $1
    AND source_key = $2
    AND COALESCE(source_etag, '') = COALESCE($3, '')
  LIMIT 1
`;

const selectLatestJobBySourceKeySql = `
  SELECT *
  FROM ingest_jobs
  WHERE source_bucket = $1
    AND source_key = $2
  ORDER BY created_at DESC
  LIMIT 1
`;

const insertJobEventSql = `
  INSERT INTO ingest_job_events (
    job_id,
    event_type,
    payload
  ) VALUES ($1, $2, $3)
  RETURNING *
`;

const updateFieldMap = {
  sourceEtag: "source_etag",
  sourceContentType: "source_content_type",
  sourceSizeBytes: "source_size_bytes",
  status: "status",
  functionActivationId: "function_activation_id",
  promptPayload: "prompt_payload",
  resultBucket: "result_bucket",
  resultKey: "result_key",
  resultMetaKey: "result_meta_key",
  responseSummary: "response_summary",
  errorCode: "error_code",
  errorMessage: "error_message",
  attemptCount: "attempt_count",
  queuedAt: "queued_at",
  processingStartedAt: "processing_started_at",
  completedAt: "completed_at"
} as const satisfies Record<keyof UpdateIngestJobInput, string>;

type DatabaseEnvLike = Pick<ApiEnv, "DATABASE_URL"> | Pick<WorkerEnv, "DATABASE_URL">;

export function getDbConfig(env: DatabaseEnvLike): DbConfig {
  return {
    databaseUrl: env.DATABASE_URL
  };
}

export function createDbPool(config: DbConfig | ApiEnv) {
  const databaseUrl = "DATABASE_URL" in config ? config.DATABASE_URL : config.databaseUrl;

  return new Pool({
    connectionString: databaseUrl
  });
}

export function createIngestJobRepository(db: DbQueryable) {
  return {
    createJob: async (input: CreateIngestJobInput) => {
      return insertJob(db, input);
    },

    createOrGetJob: async (input: CreateIngestJobInput) => {
      try {
        const job = await insertJob(db, input);

        return {
          job,
          created: true
        };
      } catch (error) {
        if (!isUniqueViolation(error)) {
          throw error;
        }

        const existing = await getJobBySourceObject(
          db,
          input.sourceBucket,
          input.sourceKey,
          input.sourceEtag ?? null
        );

        if (!existing) {
          throw error;
        }

        return {
          job: existing,
          created: false
        };
      }
    },

    updateJob: async (jobId: string, updates: UpdateIngestJobInput) => {
      const assignments = Object.entries(updateFieldMap).flatMap(([inputKey, columnName]) => {
        if (!(inputKey in updates)) {
          return [];
        }

        const rawValue = updates[inputKey as keyof UpdateIngestJobInput];
        return [{ columnName, value: normalizeDbValue(rawValue) }];
      });

      if (assignments.length === 0) {
        return getJobById(db, jobId);
      }

      const setClauses = assignments.map(
        ({ columnName }, index) => `${columnName} = $${index + 2}`
      );
      const values = assignments.map(({ value }) => value);

      const result = await db.query<IngestJobRow>(
        `
          UPDATE ingest_jobs
          SET ${setClauses.join(", ")},
              updated_at = NOW()
          WHERE id = $1
          RETURNING *
        `,
        [jobId, ...values]
      );

      return result.rows[0] ? mapJobRow(result.rows[0]) : null;
    },

    getJobById: async (jobId: string) => getJobById(db, jobId),

    getJobBySourceObject: async (sourceBucket: string, sourceKey: string, sourceEtag?: string | null) =>
      getJobBySourceObject(db, sourceBucket, sourceKey, sourceEtag ?? null),

    getLatestJobBySourceKey: async (sourceBucket: string, sourceKey: string) =>
      getLatestJobBySourceKey(db, sourceBucket, sourceKey),

    listJobsByStatuses: async (statuses: readonly IngestJobRecord["status"][], limit = 25) => {
      if (statuses.length === 0) {
        return [];
      }

      const placeholders = statuses.map((_, index) => `$${index + 1}`).join(", ");
      const result = await db.query<IngestJobRow>(
        `
          SELECT *
          FROM ingest_jobs
          WHERE status IN (${placeholders})
          ORDER BY created_at ASC
          LIMIT $${statuses.length + 1}
        `,
        [...statuses, limit]
      );

      return result.rows.map(mapJobRow);
    },

    createJobEvent: async (input: CreateIngestJobEventInput) => {
      const result = await db.query<IngestJobEventRow>(insertJobEventSql, [
        input.jobId,
        input.eventType,
        input.payload ?? null
      ]);

      return mapJobEventRow(result.rows[0]);
    }
  };
}

async function getJobById(db: DbQueryable, jobId: string) {
  const result = await db.query<IngestJobRow>(selectJobByIdSql, [jobId]);
  return result.rows[0] ? mapJobRow(result.rows[0]) : null;
}

async function getJobBySourceObject(
  db: DbQueryable,
  sourceBucket: string,
  sourceKey: string,
  sourceEtag: string | null
) {
  const result = await db.query<IngestJobRow>(selectJobBySourceObjectSql, [
    sourceBucket,
    sourceKey,
    sourceEtag
  ]);
  return result.rows[0] ? mapJobRow(result.rows[0]) : null;
}

async function getLatestJobBySourceKey(db: DbQueryable, sourceBucket: string, sourceKey: string) {
  const result = await db.query<IngestJobRow>(selectLatestJobBySourceKeySql, [sourceBucket, sourceKey]);
  return result.rows[0] ? mapJobRow(result.rows[0]) : null;
}

async function insertJob(db: DbQueryable, input: CreateIngestJobInput) {
  const result = await db.query<IngestJobRow>(insertJobSql, [
    input.id ?? randomUUID(),
    input.sourceBucket,
    input.sourceKey,
    input.sourceEtag ?? null,
    input.sourceContentType ?? null,
    input.sourceSizeBytes ?? null,
    input.triggerSource ?? "api",
    input.status ?? "pending_upload",
    input.modelId,
    input.promptPayload ?? null,
    input.resultBucket ?? null
  ]);

  return mapJobRow(result.rows[0]);
}

function mapJobRow(row: IngestJobRow): IngestJobRecord {
  return {
    id: row.id,
    sourceBucket: row.source_bucket,
    sourceKey: row.source_key,
    sourceEtag: row.source_etag,
    sourceContentType: row.source_content_type,
    sourceSizeBytes: toNullableNumber(row.source_size_bytes),
    triggerSource: row.trigger_source,
    status: row.status,
    modelId: row.model_id,
    functionActivationId: row.function_activation_id,
    promptPayload: row.prompt_payload,
    resultBucket: row.result_bucket,
    resultKey: row.result_key,
    resultMetaKey: row.result_meta_key,
    responseSummary: row.response_summary,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    attemptCount: Number(row.attempt_count),
    queuedAt: toIsoString(row.queued_at),
    processingStartedAt: toIsoString(row.processing_started_at),
    completedAt: toIsoString(row.completed_at),
    createdAt: toIsoString(row.created_at) ?? new Date().toISOString(),
    updatedAt: toIsoString(row.updated_at) ?? new Date().toISOString()
  };
}

function mapJobEventRow(row: IngestJobEventRow): IngestJobEventRecord {
  return {
    id: row.id,
    jobId: row.job_id,
    eventType: row.event_type,
    payload: row.payload,
    createdAt: toIsoString(row.created_at) ?? new Date().toISOString()
  };
}

function normalizeDbValue(value: unknown) {
  if (value instanceof Date) {
    return value;
  }

  return value ?? null;
}

function toNullableNumber(value: number | string | null) {
  if (value === null) {
    return null;
  }

  return Number(value);
}

function toIsoString(value: Date | string | null) {
  if (value === null) {
    return null;
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  return new Date(value).toISOString();
}

function isUniqueViolation(error: unknown) {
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
