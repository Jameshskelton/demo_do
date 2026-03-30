import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { config as loadDotEnv } from "dotenv";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "../../..");

const envFiles = [
  resolve(repoRoot, ".env.local"),
  resolve(repoRoot, ".env"),
  resolve(repoRoot, "infra/.env.local"),
  resolve(repoRoot, "infra/.env")
];

for (const path of envFiles) {
  if (existsSync(path)) {
    loadDotEnv({ path, override: false });
  }
}

const required = [
  "SPACES_BUCKET",
  "SPACES_REGION",
  "SPACES_ENDPOINT",
  "SPACES_ACCESS_KEY_ID",
  "SPACES_SECRET_ACCESS_KEY",
  "MODEL_ACCESS_KEY",
  "GRADIENT_MODEL_ID",
  "RESULT_BUCKET"
];

const missing = required.filter((key) => !process.env[key] || process.env[key].trim() === "");

if (missing.length > 0) {
  console.error("Function config validation failed.");
  for (const key of missing) {
    console.error(`- Missing ${key}`);
  }
  process.exit(1);
}

console.log("Function config validation succeeded.");
