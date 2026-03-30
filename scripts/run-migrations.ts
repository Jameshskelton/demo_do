import { loadApiEnv, loadLocalEnvFiles } from "../packages/shared/src/env.js";
import { applyMigrations } from "../packages/db/src/migrations.js";
import { createDbPool } from "../apps/api/src/services/db.js";

loadLocalEnvFiles();

const env = loadApiEnv();
const pool = createDbPool(env);

try {
  await applyMigrations(pool);
  console.log("Database migrations applied successfully.");
} finally {
  await pool.end();
}

