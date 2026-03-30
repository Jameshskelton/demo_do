# MVP Deploy Runbook

## 1. Preflight

1. Copy [`infra/env.example`](../env.example) to `.env.local` at the repo root.
2. Fill in all production values, including `ALLOWED_CONTENT_TYPES`, `MAX_UPLOAD_BYTES`, `MAX_RETRY_ATTEMPTS`, and `RECONCILE_BATCH_SIZE`.
3. Run:

```bash
npm install
npm run validate:foundation
npm run migrate:db
npx tsc -p apps/api/tsconfig.json --noEmit
npx tsc -p apps/worker/tsconfig.json --noEmit
```

## 2. Deploy The Function

Deploy the ingest function from the repo root:

```bash
doctl serverless deploy functions/ingest
```

Confirm the action name stays `pipeline/process-object` and the namespace matches `FUNCTIONS_API_BASE_URL`.

## 3. Deploy App Platform

1. Update [`infra/app-spec.yaml`](../app-spec.yaml) with your repo and production env values.
2. Create or update the app from the spec.
3. Confirm the API component runs `npm run start:api`.
4. Confirm the worker component runs `npm run start:worker`.
5. After deployment, verify `GET /healthz` returns `200`.

## 4. Apply Spaces Lifecycle Rules

Apply the starter retention policy from [`infra/spaces/lifecycle.json`](../spaces/lifecycle.json):

```bash
aws s3api put-bucket-lifecycle-configuration \
  --endpoint-url https://nyc3.digitaloceanspaces.com \
  --bucket YOUR_BUCKET_NAME \
  --lifecycle-configuration file://infra/spaces/lifecycle.json
```

The checked-in defaults are:

- abort incomplete multipart uploads after `1` day
- expire `incoming/` after `14` days
- expire `failed/` after `30` days
- expire `results/` after `90` days

Tune those retention windows before broad production traffic if you need longer audit history.

## 5. Configure Alerts And Dashboards

Use DigitalOcean-native observability only:

- App Platform Insights: watch API and worker CPU, memory, restarts, and deployment failures
- App Platform Alerts: notify on unhealthy deployments and repeated restarts
- Managed PostgreSQL metrics: watch CPU, storage, connections, and disk growth
- Function activation history: watch failure rate and long-running activations

For logs, use the structured JSON emitted by the API, worker, and Function. Filter by `jobId`, `activationId`, `event`, `component`, and `level`.

## 6. Run The Smoke Test

Use the live smoke test after every deploy:

```bash
SMOKE_TEST_API_BASE_URL=https://YOUR_API_DOMAIN npm run smoke:test
```

The script checks:

1. `GET /healthz`
2. `POST /v1/uploads`
3. upload to the presigned URL
4. `POST /v1/uploads/:jobId/complete`
5. poll `GET /v1/jobs/:jobId` to a terminal status

See [`infra/runbooks/smoke-test.md`](./smoke-test.md) for the operator checklist.
