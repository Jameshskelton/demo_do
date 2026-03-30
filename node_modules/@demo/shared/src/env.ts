import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { config as loadDotEnv } from "dotenv";
import { z } from "zod";

import {
  DEFAULT_ALLOWED_CONTENT_TYPES,
  DEFAULT_MAX_UPLOAD_BYTES,
  parseAllowedContentTypes
} from "./upload-policy.js";

const ENV_FILES = [
  ".env.local",
  ".env",
  "infra/.env.local",
  "infra/.env"
];

const secretKeys = new Set([
  "SPACES_ACCESS_KEY_ID",
  "SPACES_SECRET_ACCESS_KEY",
  "FUNCTIONS_API_TOKEN",
  "MODEL_ACCESS_KEY",
  "DATABASE_URL"
]);

const nonEmptyString = z.string().trim().min(1);
const httpUrl = z.string().url();
const booleanFromEnv = z.preprocess((value) => {
  if (typeof value === "boolean") {
    return value;
  }

  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();

    if (["true", "1", "yes", "on"].includes(normalized)) {
      return true;
    }

    if (["false", "0", "no", "off"].includes(normalized)) {
      return false;
    }
  }

  return value;
}, z.boolean());
const contentTypesFromEnv = z
  .string()
  .default(DEFAULT_ALLOWED_CONTENT_TYPES.join(","))
  .transform((value) => parseAllowedContentTypes(value));

const spacesSchema = {
  SPACES_BUCKET: nonEmptyString,
  SPACES_REGION: nonEmptyString,
  SPACES_ENDPOINT: httpUrl,
  SPACES_ACCESS_KEY_ID: nonEmptyString,
  SPACES_SECRET_ACCESS_KEY: nonEmptyString
};

export const apiEnvSchema = z.object({
  ALLOWED_CONTENT_TYPES: contentTypesFromEnv,
  API_PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: nonEmptyString,
  FUNCTIONS_ACTION_NAME: nonEmptyString,
  FUNCTIONS_API_BASE_URL: httpUrl,
  FUNCTIONS_API_TOKEN: nonEmptyString,
  GRADIENT_MODEL_ID: nonEmptyString,
  MAX_UPLOAD_BYTES: z.coerce.number().int().positive().default(DEFAULT_MAX_UPLOAD_BYTES),
  RESULT_BUCKET: nonEmptyString,
  SPACES_FORCE_PATH_STYLE: booleanFromEnv.default(false),
  UPLOAD_URL_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  ...spacesSchema
});

export const workerEnvSchema = z.object({
  ALLOWED_CONTENT_TYPES: contentTypesFromEnv,
  DATABASE_URL: nonEmptyString,
  FUNCTIONS_ACTION_NAME: nonEmptyString,
  FUNCTIONS_API_BASE_URL: httpUrl,
  FUNCTIONS_API_TOKEN: nonEmptyString,
  GRADIENT_MODEL_ID: nonEmptyString,
  MAX_RETRY_ATTEMPTS: z.coerce.number().int().nonnegative().default(3),
  POLL_INTERVAL_MS: z.coerce.number().int().positive().default(30000),
  POLL_PREFIX: nonEmptyString.default("incoming/"),
  RECONCILE_BATCH_SIZE: z.coerce.number().int().positive().default(25),
  RESULT_BUCKET: nonEmptyString,
  ...spacesSchema
});

export const functionEnvSchema = z.object({
  ALLOWED_CONTENT_TYPES: contentTypesFromEnv,
  GRADIENT_API_STYLE: z.enum(["auto", "chat_completions", "responses"]).default("auto"),
  GRADIENT_BASE_URL: httpUrl.default("https://inference.do-ai.run/v1"),
  GRADIENT_MODEL_ID: nonEmptyString,
  MAX_EXTRACT_CHARS: z.coerce.number().int().positive().default(100000),
  MAX_SOURCE_BYTES: z.coerce.number().int().positive().default(5242880),
  MODEL_ACCESS_KEY: nonEmptyString,
  RESULT_BUCKET: nonEmptyString,
  ...spacesSchema
});

export type ApiEnv = z.infer<typeof apiEnvSchema>;
export type WorkerEnv = z.infer<typeof workerEnvSchema>;
export type FunctionEnv = z.infer<typeof functionEnvSchema>;

export function loadLocalEnvFiles(rootDir = process.cwd()) {
  for (const relativePath of ENV_FILES) {
    const path = resolve(rootDir, relativePath);

    if (existsSync(path)) {
      loadDotEnv({ path, override: true });
    }
  }
}

function parseEnv<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, scope: string): T {
  const parsed = schema.safeParse(process.env);

  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => {
        const key = issue.path.join(".") || "env";
        return `- ${key}: ${issue.message}`;
      })
      .join("\n");

    throw new Error(`Invalid ${scope} configuration:\n${issues}`);
  }

  return parsed.data;
}

export function loadApiEnv() {
  return parseEnv(apiEnvSchema, "api");
}

export function loadWorkerEnv() {
  return parseEnv(workerEnvSchema, "worker");
}

export function loadFunctionEnv() {
  return parseEnv(functionEnvSchema, "function");
}

export function sanitizeEnv<T extends Record<string, unknown>>(env: T) {
  return Object.fromEntries(
    Object.entries(env).map(([key, value]) => [
      key,
      secretKeys.has(key) ? redact(value) : value
    ])
  );
}

function redact(value: unknown) {
  if (typeof value !== "string") {
    return "***";
  }

  if (value.length <= 4) {
    return "****";
  }

  return `${value.slice(0, 2)}***${value.slice(-2)}`;
}
