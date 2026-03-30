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

export function loadFunctionEnv() {
  const missing = required.filter((key) => !process.env[key] || process.env[key].trim() === "");

  if (missing.length > 0) {
    throw new Error(`Missing function environment variables: ${missing.join(", ")}`);
  }

  return {
    SPACES_BUCKET: process.env.SPACES_BUCKET,
    SPACES_REGION: process.env.SPACES_REGION,
    SPACES_ENDPOINT: process.env.SPACES_ENDPOINT,
    SPACES_ACCESS_KEY_ID: process.env.SPACES_ACCESS_KEY_ID,
    SPACES_SECRET_ACCESS_KEY: process.env.SPACES_SECRET_ACCESS_KEY,
    MODEL_ACCESS_KEY: process.env.MODEL_ACCESS_KEY,
    GRADIENT_BASE_URL: process.env.GRADIENT_BASE_URL ?? "https://inference.do-ai.run/v1",
    GRADIENT_API_STYLE: process.env.GRADIENT_API_STYLE ?? "auto",
    GRADIENT_MODEL_ID: process.env.GRADIENT_MODEL_ID,
    RESULT_BUCKET: process.env.RESULT_BUCKET,
    MAX_SOURCE_BYTES: Number(process.env.MAX_SOURCE_BYTES ?? 5242880),
    MAX_EXTRACT_CHARS: Number(process.env.MAX_EXTRACT_CHARS ?? 100000)
  };
}
