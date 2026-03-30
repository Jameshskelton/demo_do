# First Public Commit Plan

Use this plan to publish the repository cleanly on GitHub.

## Commit 1: Public Template Base

Include:

- `README.md`
- application code under `apps/`, `packages/`, and `functions/`
- migrations
- verification scripts
- `infra/env.example`
- runbooks and blueprint docs
- `.gitignore`

Do not include:

- `.env.local`
- `infra/certs/`
- `functions/ingest/.deployed/`
- `functions/ingest/packages/pipeline/process-object/__deployer__.zip`
- local output files

Suggested message:

```text
feat: publish document ingest pipeline starter
```

## Commit 2: Optional Demo Assets

Include only if you want them public:

- sample request payloads
- example input files that contain no private data
- diagrams or screenshots for the README

Suggested message:

```text
docs: add public demo assets and examples
```

## Commit 3: Optional Deployment Automation

Include later if you want a smoother onboarding story:

- helper scripts for provisioning or deployment
- GitHub Actions
- Terraform or additional infrastructure automation

Suggested message:

```text
chore: add deployment automation
```

## Pre-Push Review

Run these commands before the first push:

```bash
git init
git add .
git status
rg -n "/Users/|faas-|fn-[a-f0-9-]{8,}|do-user-|digitaloceanspaces.com|MODEL_ACCESS_KEY|FUNCTIONS_API_TOKEN|SPACES_SECRET_ACCESS_KEY|DATABASE_URL" .
```

If the search finds real credentials, bucket names, namespace IDs, or machine-specific paths, replace them before pushing.
