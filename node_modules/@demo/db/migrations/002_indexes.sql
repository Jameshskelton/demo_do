CREATE UNIQUE INDEX IF NOT EXISTS ingest_jobs_source_object_uidx
  ON ingest_jobs (source_bucket, source_key, COALESCE(source_etag, ''));

CREATE INDEX IF NOT EXISTS ingest_jobs_status_created_idx
  ON ingest_jobs (status, created_at DESC);

CREATE INDEX IF NOT EXISTS ingest_jobs_activation_idx
  ON ingest_jobs (function_activation_id);

CREATE INDEX IF NOT EXISTS ingest_job_events_job_created_idx
  ON ingest_job_events (job_id, created_at DESC);

