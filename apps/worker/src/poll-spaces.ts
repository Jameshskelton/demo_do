import type { WorkerEnv } from "../../../packages/shared/src/env.js";

type WorkerPollEnvLike = Pick<
  WorkerEnv,
  "SPACES_BUCKET" | "SPACES_ENDPOINT"
> & {
  POLL_PREFIX?: string;
  POLL_INTERVAL_MS?: number;
  RECONCILE_BATCH_SIZE?: number;
};

export function pollSpacesConfig(env: WorkerPollEnvLike) {
  return {
    bucket: env.SPACES_BUCKET,
    endpoint: env.SPACES_ENDPOINT,
    pollPrefix: env.POLL_PREFIX ?? "incoming/",
    pollIntervalMs: env.POLL_INTERVAL_MS ?? 30000,
    reconcileBatchSize: env.RECONCILE_BATCH_SIZE ?? 25
  };
}
