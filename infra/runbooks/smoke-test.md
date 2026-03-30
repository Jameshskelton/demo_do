# Smoke Test Checklist

Run this after each production deploy:

```bash
SMOKE_TEST_API_BASE_URL=https://YOUR_API_DOMAIN npm run smoke:test
```

## Pass Criteria

1. `GET /healthz` returns `200`
2. `POST /v1/uploads` returns a presigned upload URL
3. the upload to Spaces succeeds
4. `POST /v1/uploads/:jobId/complete` returns `queued`
5. `GET /v1/jobs/:jobId` reaches `succeeded`
6. the job response includes `activationId`, `result.key`, and `result.metaKey`

## Manual Follow-Up

If the smoke test fails:

1. inspect API logs for the `jobId`
2. inspect worker logs for the same `jobId`
3. inspect Function activation history for the `activationId`
4. confirm the source object exists in Spaces
5. confirm `response.json` and `meta.json` were or were not written as expected
6. confirm the database row reflects the latest status and error fields
