# Document Ingest Pipeline Blueprint

## Goal

Build an MVP where a file lands in DigitalOcean Spaces, the app detects it, a DigitalOcean Function reads it, converts the content into a JSON prompt payload, sends that payload to a DigitalOcean Gradient serverless inference endpoint, and persists the result to Spaces plus job metadata to a DigitalOcean Managed PostgreSQL database.

This blueprint chooses the safest current DigitalOcean-only path:

- Store the canonical file and model output in Spaces.
- Keep job state and search/filter metadata in Managed PostgreSQL.
- Invoke the Function asynchronously through the Functions REST API.
- Use an App Platform API as the control plane.
- Add an App Platform worker only if files can appear in Spaces outside your own upload flow.

## Recommended MVP Scope

Start with these constraints:

- Supported file types: `.txt`, `.md`, `.csv`, `.json`
- Max file size: `5 MB`
- Max extracted text sent to the model: `100,000` characters
- One inference task: `extract structured summary`
- One output format: JSON
- One model configured by env var: `GRADIENT_MODEL_ID`

Phase 2 can add PDFs, OCR, image inputs, chunking across multiple inference calls, and richer result schemas.

## End-to-End Architecture

### Primary Flow

1. Client asks the API for an upload session.
2. API creates a `pending_upload` job row in PostgreSQL.
3. API returns a presigned Spaces upload URL and the target object key.
4. Client uploads the file directly to Spaces.
5. Client calls the API to mark the upload complete.
6. API updates the row to `queued` and invokes the Function asynchronously.
7. Function downloads the object from Spaces.
8. Function extracts text, builds a JSON prompt payload, and calls Gradient serverless inference.
9. Function writes `response.json` and `meta.json` back to Spaces.
10. API or a small reconciler updates the job row to `succeeded` or `failed`.

### Why This Shape

- It avoids relying on a native Spaces-to-Function trigger.
- It avoids requiring the Function to write directly to PostgreSQL.
- It keeps large outputs out of the database.
- It gives you idempotency and auditability with a simple job table.

### Fallback For External Uploads

If files can appear in Spaces without using your app:

- Add an App Platform worker that polls the `incoming/` prefix.
- For each unseen `(bucket, key, etag)`, create or reuse a job row and invoke the Function.
- Add a scheduled App Platform job every 15 minutes to reconcile stuck jobs.

## Proposed Repo Structure

```text
repository-root/
├── apps/
│   ├── api/
│   │   ├── src/
│   │   │   ├── routes/
│   │   │   │   ├── uploads.ts
│   │   │   │   └── jobs.ts
│   │   │   ├── services/
│   │   │   │   ├── db.ts
│   │   │   │   ├── spaces.ts
│   │   │   │   └── functions.ts
│   │   │   ├── lib/
│   │   │   │   ├── env.ts
│   │   │   │   └── validators.ts
│   │   │   └── index.ts
│   │   ├── package.json
│   │   └── tsconfig.json
│   └── worker/
│       ├── src/
│       │   ├── poll-spaces.ts
│       │   └── reconcile-jobs.ts
│       ├── package.json
│       └── tsconfig.json
├── functions/
│   └── ingest/
│       ├── project.yml
│       ├── package.json
│       └── packages/
│           └── pipeline/
│               └── process-object/
│                   ├── index.js
│                   ├── prompt-schema.json
│                   └── helpers/
│                       ├── spaces.js
│                       ├── extract.js
│                       ├── gradient.js
│                       └── results.js
├── packages/
│   ├── shared/
│   │   ├── src/
│   │   │   ├── job-types.ts
│   │   │   ├── function-contract.ts
│   │   │   └── output-schema.ts
│   │   ├── package.json
│   │   └── tsconfig.json
│   └── db/
│       ├── migrations/
│       │   ├── 001_init.sql
│       │   └── 002_indexes.sql
│       └── queries/
├── infra/
│   ├── app-spec.yaml
│   ├── env.example
│   └── runbooks/
│       ├── deploy.md
│       └── rollback.md
└── MVP_BLUEPRINT.md
```

## Component Responsibilities

### `apps/api`

Owns:

- creating upload sessions
- generating presigned Spaces URLs
- creating and updating job rows
- invoking the Function asynchronously
- serving job status to the client

Recommended endpoints:

- `POST /v1/uploads`
- `POST /v1/uploads/:jobId/complete`
- `GET /v1/jobs/:jobId`

### `apps/worker`

Owns:

- polling Spaces if uploads bypass the API
- reconciling queued or processing jobs that need retries
- checking Function activation records for async completion

This component is optional for the first version if all uploads go through your API.

### `functions/ingest`

Owns:

- reading one object from Spaces
- extracting text
- building the JSON prompt payload
- calling Gradient inference
- writing the result artifacts back to Spaces

### `packages/shared`

Owns shared TypeScript types for:

- API payloads
- job status values
- Function input and output
- output JSON schema

### `packages/db`

Owns:

- SQL migrations
- query helpers
- indexes and operational notes

## Database Schema

Use Managed PostgreSQL and keep the database small and relational. The database stores state, not raw file contents.

### `001_init.sql`

```sql
CREATE EXTENSION IF NOT EXISTS pgcrypto;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_type
    WHERE typname = 'ingest_job_status'
  ) THEN
    CREATE TYPE ingest_job_status AS ENUM (
      'pending_upload',
      'uploaded',
      'queued',
      'processing',
      'succeeded',
      'failed'
    );
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS ingest_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_bucket TEXT NOT NULL,
  source_key TEXT NOT NULL,
  source_etag TEXT,
  source_content_type TEXT,
  source_size_bytes BIGINT,
  trigger_source TEXT NOT NULL DEFAULT 'api',
  status ingest_job_status NOT NULL DEFAULT 'pending_upload',
  model_id TEXT NOT NULL,
  function_activation_id TEXT,
  prompt_payload JSONB,
  result_bucket TEXT,
  result_key TEXT,
  result_meta_key TEXT,
  response_summary JSONB,
  error_code TEXT,
  error_message TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  queued_at TIMESTAMPTZ,
  processing_started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ingest_job_events (
  id BIGSERIAL PRIMARY KEY,
  job_id UUID NOT NULL REFERENCES ingest_jobs(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  payload JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

### `002_indexes.sql`

```sql
CREATE UNIQUE INDEX IF NOT EXISTS ingest_jobs_source_object_uidx
  ON ingest_jobs (source_bucket, source_key, COALESCE(source_etag, ''));

CREATE INDEX IF NOT EXISTS ingest_jobs_status_created_idx
  ON ingest_jobs (status, created_at DESC);

CREATE INDEX IF NOT EXISTS ingest_jobs_activation_idx
  ON ingest_jobs (function_activation_id);

CREATE INDEX IF NOT EXISTS ingest_job_events_job_created_idx
  ON ingest_job_events (job_id, created_at DESC);
```

### Status Semantics

- `pending_upload`: upload session created, object not confirmed yet
- `uploaded`: object exists in Spaces, but processing has not been requested yet
- `queued`: async Function invocation requested
- `processing`: worker has observed the activation start or the Function has emitted progress
- `succeeded`: output artifacts exist in Spaces and metadata is finalized
- `failed`: unrecoverable error after retry policy

### What Goes In The Database

Store in PostgreSQL:

- job status
- object identity
- small metadata
- prompt payload for audit/debugging
- compact response summary
- activation ID
- retry/error info

Store in Spaces:

- source files
- raw model output
- normalized output JSON
- per-job metadata artifacts

## Spaces Layout

Use a single bucket for the MVP:

```text
incoming/{jobId}/original.ext
results/{jobId}/response.json
results/{jobId}/meta.json
failed/{jobId}/error.json
```

You can split buckets later if access patterns or lifecycle rules diverge.

## Function Contract

### Invocation Mode

Recommended:

- invoke with the Functions REST API
- use `blocking=false`
- store the returned `activationId` in PostgreSQL

Do not rely on a public web Function URL for long-running work.

### Input Payload To The Function

```json
{
  "job_id": "2e3a7a71-8f3b-4fd3-8d7c-1fd04df9dd27",
  "bucket": "my-mvp-space",
  "key": "incoming/2e3a7a71-8f3b-4fd3-8d7c-1fd04df9dd27/original.txt",
  "etag": "\"6805f2cfc46c0f04559748bb039d69ae\"",
  "content_type": "text/plain",
  "model_id": "REPLACE_AT_DEPLOY_TIME",
  "result_bucket": "my-mvp-space",
  "result_prefix": "results/",
  "output_schema_version": "v1"
}
```

### Function Processing Rules

1. Validate required fields.
2. Download the object from Spaces.
3. Reject unsupported MIME types.
4. Convert bytes to normalized UTF-8 text.
5. Truncate to the configured input ceiling.
6. Build a JSON prompt payload.
7. Call Gradient serverless inference.
8. Validate the model output as JSON.
9. Write `response.json` and `meta.json` to Spaces.
10. Return a compact result body.

### Prompt Payload Shape

This is the JSON object your Function builds before sending it to Gradient:

```json
{
  "task": "extract_structured_summary",
  "schema_version": "v1",
  "source": {
    "bucket": "my-mvp-space",
    "key": "incoming/2e3a7a71-8f3b-4fd3-8d7c-1fd04df9dd27/original.txt",
    "content_type": "text/plain"
  },
  "document": {
    "text": "Normalized file content goes here"
  },
  "output_schema": {
    "title": "string",
    "summary": "string",
    "keywords": ["string"],
    "entities": [
      {
        "name": "string",
        "type": "string"
      }
    ]
  }
}
```

### Gradient Request Shape

For the MVP, keep it simple and ask the model to return JSON only:

```json
{
  "model": "GRADIENT_MODEL_ID",
  "messages": [
    {
      "role": "system",
      "content": "Return valid JSON only. Do not include markdown."
    },
    {
      "role": "user",
      "content": "{\"task\":\"extract_structured_summary\", ...}"
    }
  ],
  "temperature": 0.1,
  "max_completion_tokens": 800
}
```

### Success Result Body

This is what the Function should return in its activation record result:

```json
{
  "ok": true,
  "job_id": "2e3a7a71-8f3b-4fd3-8d7c-1fd04df9dd27",
  "status": "succeeded",
  "model_id": "REPLACE_AT_DEPLOY_TIME",
  "result_key": "results/2e3a7a71-8f3b-4fd3-8d7c-1fd04df9dd27/response.json",
  "result_meta_key": "results/2e3a7a71-8f3b-4fd3-8d7c-1fd04df9dd27/meta.json",
  "usage": {
    "prompt_tokens": 123,
    "completion_tokens": 456,
    "total_tokens": 579
  }
}
```

### Failure Result Body

```json
{
  "ok": false,
  "job_id": "2e3a7a71-8f3b-4fd3-8d7c-1fd04df9dd27",
  "status": "failed",
  "error_code": "UNSUPPORTED_CONTENT_TYPE",
  "error_message": "Only text/plain, text/markdown, text/csv, and application/json are supported in MVP"
}
```

## API Contract

### `POST /v1/uploads`

Purpose:

- create a job row
- reserve the object key
- return a presigned Spaces upload URL

Request:

```json
{
  "filename": "notes.txt",
  "contentType": "text/plain",
  "sizeBytes": 1042
}
```

Response:

```json
{
  "jobId": "2e3a7a71-8f3b-4fd3-8d7c-1fd04df9dd27",
  "bucket": "my-mvp-space",
  "key": "incoming/2e3a7a71-8f3b-4fd3-8d7c-1fd04df9dd27/original.txt",
  "uploadUrl": "https://..."
}
```

### `POST /v1/uploads/:jobId/complete`

Purpose:

- verify the object exists in Spaces
- update the row to `queued`
- invoke the Function asynchronously
- save the returned activation ID

Request:

```json
{
  "etag": "\"6805f2cfc46c0f04559748bb039d69ae\""
}
```

Response:

```json
{
  "jobId": "2e3a7a71-8f3b-4fd3-8d7c-1fd04df9dd27",
  "status": "queued",
  "activationId": "b68492d6875840148492d687586014f5"
}
```

### `GET /v1/jobs/:jobId`

Response:

```json
{
  "jobId": "2e3a7a71-8f3b-4fd3-8d7c-1fd04df9dd27",
  "status": "succeeded",
  "result": {
    "bucket": "my-mvp-space",
    "key": "results/2e3a7a71-8f3b-4fd3-8d7c-1fd04df9dd27/response.json"
  }
}
```

## Environment Variables

### API

```text
ALLOWED_CONTENT_TYPES=text/plain,text/markdown,text/csv,application/json
MAX_UPLOAD_BYTES=5242880
DATABASE_URL=
SPACES_BUCKET=
SPACES_REGION=
SPACES_ENDPOINT=
SPACES_ACCESS_KEY_ID=
SPACES_SECRET_ACCESS_KEY=
FUNCTIONS_API_BASE_URL=
FUNCTIONS_API_TOKEN=
FUNCTIONS_ACTION_NAME=pipeline/process-object
GRADIENT_MODEL_ID=
RESULT_BUCKET=
```

### Function

```text
ALLOWED_CONTENT_TYPES=text/plain,text/markdown,text/csv,application/json
SPACES_BUCKET=
SPACES_REGION=
SPACES_ENDPOINT=
SPACES_ACCESS_KEY_ID=
SPACES_SECRET_ACCESS_KEY=
MODEL_ACCESS_KEY=
GRADIENT_MODEL_ID=
RESULT_BUCKET=
MAX_SOURCE_BYTES=5242880
MAX_EXTRACT_CHARS=100000
```

### Worker

```text
ALLOWED_CONTENT_TYPES=text/plain,text/markdown,text/csv,application/json
DATABASE_URL=
SPACES_BUCKET=
SPACES_REGION=
SPACES_ENDPOINT=
SPACES_ACCESS_KEY_ID=
SPACES_SECRET_ACCESS_KEY=
FUNCTIONS_API_BASE_URL=
FUNCTIONS_API_TOKEN=
FUNCTIONS_ACTION_NAME=pipeline/process-object
GRADIENT_MODEL_ID=
RESULT_BUCKET=
MAX_RETRY_ATTEMPTS=3
POLL_PREFIX=incoming/
POLL_INTERVAL_MS=30000
RECONCILE_BATCH_SIZE=25
```

## Deployment Sequence

### 1. Create Core DigitalOcean Resources

Create:

- one Spaces bucket
- one Spaces access key pair scoped to the bucket
- one Managed PostgreSQL cluster
- one Gradient model access key
- one Functions namespace
- one App Platform app

Name suggestion:

- Spaces bucket: `mvp-ingest-${env}`
- Postgres cluster: `mvp-pg-${env}`
- Functions namespace: `mvp-fn-${env}`
- App Platform app: `mvp-control-${env}`

### 2. Choose A Current Gradient Model

Before deployment, call the Gradient models endpoint and pick one currently available model ID for the MVP. Keep it in `GRADIENT_MODEL_ID` so you can swap later without code changes.

### 3. Provision The Database

Create:

- database: `app`
- user: `app_user`

Run the SQL in `packages/db/migrations`.

### 4. Set Up Spaces Layout

Create or reserve these prefixes:

- `incoming/`
- `results/`
- `failed/`

### 5. Deploy The Function

Deploy `functions/ingest` with `doctl serverless deploy`.

The Function should:

- use a supported runtime
- set memory to `512 MB` to start
- set timeout to `120000` to `300000` ms initially

### 6. Capture The Function REST API Details

From the Functions control panel, capture:

- namespace REST API base URL
- authorization token
- action name

Use those in the API and worker env vars.

### 7. Deploy The App Platform API

Deploy `apps/api` as a web service.

Connect it to:

- Managed PostgreSQL
- Spaces credentials
- Functions REST API token and base URL

### 8. Deploy The Optional Worker

Only if you need external uploads or reconciliation:

- deploy `apps/worker` as an App Platform worker
- if desired, add a scheduled App Platform job every 15 minutes for repair tasks

### 9. Smoke Test The Happy Path

Test in this order:

1. `POST /v1/uploads`
2. upload a `.txt` file to the presigned URL
3. `POST /v1/uploads/:jobId/complete`
4. verify `activationId` stored in PostgreSQL
5. verify `results/{jobId}/response.json` exists in Spaces
6. verify `GET /v1/jobs/:jobId` returns `succeeded`

### 10. Add Guardrails Before Real Traffic

Add:

- file type allowlist
- file size limit
- per-job retry limit
- structured logs with `job_id`
- dashboards or alerts on failed jobs
- Spaces lifecycle rules for `incoming/`, `failed/`, and `results/`
- a repeatable post-deploy smoke test

## Retry Policy

Use a simple initial policy:

- retry on network and `5xx` model/API failures
- retry at most `3` times
- do not retry on unsupported file type or invalid input
- backoff: `30s`, `2m`, `10m`

Record each retry as a row in `ingest_job_events`.

## What Not To Build In MVP

Skip these until the core path works:

- OCR
- PDFs
- multipart chunk orchestration
- user accounts and multi-tenant auth
- websockets
- custom dashboards
- schema-per-customer outputs

## First Implementation Order

Build in this exact order:

1. SQL schema and migrations
2. API upload session endpoint
3. Spaces presigned upload flow
4. Function that reads a `.txt` file and writes a stub result
5. Gradient call from the Function
6. job status endpoint
7. worker reconciliation

## Source Notes

This blueprint is based on the current DigitalOcean docs for:

- Gradient serverless inference
- Functions async invocation
- Functions limits and configuration
- App Platform workers and scheduled jobs
- Managed Databases
- Spaces object storage
