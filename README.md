# Document Ingest Pipeline

A GitHub-ready starter for ingesting files from object storage, summarizing them with an LLM, and writing structured results back to storage plus job metadata to PostgreSQL.

This repository is implemented against DigitalOcean:

- Spaces for file storage
- Functions for asynchronous document processing
- Gradient serverless inference for the model call
- Managed PostgreSQL for job state
- App Platform API and worker components for orchestration

## What It Does

1. A client requests a presigned upload URL.
2. The client uploads a file directly to Spaces.
3. The API marks the job as ready and invokes a Function asynchronously.
4. The Function reads the object, builds a prompt payload, calls the model, and stores `response.json` plus `meta.json`.
5. The API and worker reconcile function status into a single job record the client can poll.

## MVP Scope

- Text-like source files: `.txt`, `.md`, `.csv`, `.json`
- Max upload size: `5 MB`
- One structured-summary task
- Result artifacts written to object storage
- Job lifecycle persisted in PostgreSQL

## Repository Layout

```text
apps/
  api/                 HTTP API for upload sessions and job status
  worker/              reconciler and optional Spaces poller
functions/
  ingest/              DigitalOcean Function package
packages/
  db/                  migrations and DB helpers
  shared/              shared types, env parsing, and logging
infra/
  app-spec.yaml        App Platform template
  env.example          required environment variables
  runbooks/            deploy, rollback, ops, and smoke test docs
scripts/
  *.ts                 validation and verification scripts
```

## Quick Start

1. Copy `infra/env.example` to `.env.local`.
2. Fill in your DigitalOcean credentials and resource IDs.
3. Install dependencies:

```bash
npm install
```

4. Validate configuration:

```bash
npm run validate:foundation
```

5. Run migrations:

```bash
npm run migrate:db
```

6. Start the API:

```bash
npm run start:api
```

7. Optionally start the worker:

```bash
npm run start:worker
```

## Verification Scripts

- `npm run verify:db-layer`
- `npm run verify:upload-flow`
- `npm run verify:gradient-integration`
- `npm run verify:reliability`
- `npm run smoke:test`

## Publishing Notes

Before pushing this repo to GitHub:

- keep `.env.local`, deployment artifacts, and local certs out of Git
- use [PUBLIC_REPO_CHECKLIST.md](./PUBLIC_REPO_CHECKLIST.md)
- rotate any real credentials that were used during local development

## Reference Docs

- [MVP_BLUEPRINT.md](./MVP_BLUEPRINT.md)
- [infra/runbooks/deploy.md](./infra/runbooks/deploy.md)
- [infra/runbooks/smoke-test.md](./infra/runbooks/smoke-test.md)
