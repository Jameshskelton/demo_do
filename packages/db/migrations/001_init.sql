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

