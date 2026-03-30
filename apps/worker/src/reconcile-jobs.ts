import type { WorkerEnv } from "../../../packages/shared/src/env.js";

type WorkerReconcileEnvLike = Pick<
  WorkerEnv,
  | "DATABASE_URL"
  | "FUNCTIONS_API_BASE_URL"
  | "FUNCTIONS_ACTION_NAME"
> & {
  GRADIENT_MODEL_ID?: string;
  RESULT_BUCKET?: string;
  MAX_RETRY_ATTEMPTS?: number;
  RECONCILE_BATCH_SIZE?: number;
};

export function reconcileJobsConfig(env: WorkerReconcileEnvLike) {
  return {
    databaseUrl: env.DATABASE_URL,
    functionsApiBaseUrl: env.FUNCTIONS_API_BASE_URL,
    actionName: env.FUNCTIONS_ACTION_NAME,
    gradientModelId: env.GRADIENT_MODEL_ID ?? "",
    resultBucket: env.RESULT_BUCKET ?? "",
    maxRetryAttempts: env.MAX_RETRY_ATTEMPTS ?? 3,
    reconcileBatchSize: env.RECONCILE_BATCH_SIZE ?? 25
  };
}
