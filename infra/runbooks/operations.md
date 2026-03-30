# MVP Operations Notes

## Structured Logs

The runtime now emits JSON logs from:

- API request handling
- upload/session dispatch
- job reconciliation
- worker cycles
- DigitalOcean Function execution

Recommended log filters:

- `jobId`
- `activationId`
- `event`
- `component`
- `level`

## Dashboards

Use the DigitalOcean Control Panel as the default operations dashboard:

- App Platform Insights for the API service
- App Platform Insights for the worker
- Managed PostgreSQL metrics
- Functions activation history

Minimum dashboard checks before launch:

1. API restart count stays at `0`
2. worker restart count stays at `0`
3. API memory stays comfortably below the selected plan limit
4. database connections stay below the cluster limit
5. failed function activations are visible and explainable

## Alerts

Configure alerts for:

- repeated App Platform restarts
- failed deployments
- Managed PostgreSQL high CPU
- Managed PostgreSQL storage growth
- repeated failed jobs visible in logs or activation history

## Lifecycle Policy

The starter Spaces retention policy is in [`infra/spaces/lifecycle.json`](../spaces/lifecycle.json).

Review these before production launch:

1. whether `results/` should be retained longer than `90` days
2. whether `incoming/` should be retained longer for audit or replay
3. whether `failed/` needs a longer retention window for incident review
