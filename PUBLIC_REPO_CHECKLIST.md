# Public Repo Checklist

Use this checklist before publishing the repository to GitHub.

## Safe To Share

- Application source code under `apps/`, `packages/`, and `functions/`
- Infrastructure templates such as `infra/env.example`, `infra/app-spec.yaml`, and `infra/spaces/lifecycle.json`
- Documentation and runbooks after replacing local filesystem links with repo-relative links

## Do Not Commit

- `.env.local`
- `infra/certs/`
- `functions/ingest/.deployed/`
- `functions/ingest/packages/pipeline/process-object/__deployer__.zip`
- Any local logs, downloaded outputs, or copied production data

## Before You Publish

1. Confirm `.gitignore` excludes local secrets and deployment artifacts.
2. Review `git diff --cached` before the first commit.
3. Search for local identifiers:

```bash
rg -n "/Users/|faas-|fn-[a-f0-9-]{8,}|do-user-|digitaloceanspaces.com|MODEL_ACCESS_KEY|FUNCTIONS_API_TOKEN|SPACES_SECRET_ACCESS_KEY|DATABASE_URL" .
```

4. Replace any remaining real hostnames, bucket names, namespace IDs, or usernames with placeholders.
5. Make sure example values live only in `infra/env.example`, never in `.env.local`.

## If You Already Exposed A Secret

Rotate it before publishing:

- DigitalOcean Functions namespace access key
- Spaces access key
- Gradient model access key
- Managed PostgreSQL password

## Recommended First Commit Scope

- source code
- `infra/env.example`
- docs and runbooks
- migrations
- tests and verification scripts

Keep the first public commit as small and template-driven as possible. It is easier to review and safer to publish.
