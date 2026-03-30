import { PipelineError } from "./errors.js";

const defaultAllowedContentTypes = new Set([
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json"
]);

export function assertSupportedContentType(contentType, allowedContentTypes = defaultAllowedContentTypes) {
  const normalized = normalizeContentType(contentType);

  if (!normalized || !allowedContentTypes.has(normalized)) {
    throw new PipelineError(
      "Unsupported content type. Supported types are text/plain, text/markdown, text/csv, and application/json.",
      {
        code: "UNSUPPORTED_CONTENT_TYPE",
        retryable: false,
        details: {
          contentType: normalized,
          allowedContentTypes: [...allowedContentTypes]
        }
      }
    );
  }
}

export function parseStructuredSummary(rawText) {
  const normalized = stripCodeFences(rawText).trim();
  let parsed;

  try {
    parsed = JSON.parse(normalized);
  } catch (error) {
    throw new PipelineError("Model output was not valid JSON.", {
      code: "INVALID_MODEL_OUTPUT",
      retryable: false,
      details: {
        message: error instanceof Error ? error.message : "Unknown JSON parse error."
      }
    });
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new PipelineError("Model output must be a JSON object.", {
      code: "INVALID_MODEL_OUTPUT",
      retryable: false
    });
  }

  const candidate = parsed;

  if (typeof candidate.title !== "string" || candidate.title.trim() === "") {
    throw new PipelineError("Model output is missing a valid title.", {
      code: "INVALID_MODEL_OUTPUT",
      retryable: false
    });
  }

  if (typeof candidate.summary !== "string" || candidate.summary.trim() === "") {
    throw new PipelineError("Model output is missing a valid summary.", {
      code: "INVALID_MODEL_OUTPUT",
      retryable: false
    });
  }

  if (!Array.isArray(candidate.keywords) || !candidate.keywords.every(isNonEmptyString)) {
    throw new PipelineError("Model output must include a keywords array of strings.", {
      code: "INVALID_MODEL_OUTPUT",
      retryable: false
    });
  }

  if (!Array.isArray(candidate.entities) || !candidate.entities.every(isEntity)) {
    throw new PipelineError("Model output must include an entities array of {name,type} objects.", {
      code: "INVALID_MODEL_OUTPUT",
      retryable: false
    });
  }

  return {
    title: candidate.title.trim(),
    summary: candidate.summary.trim(),
    keywords: candidate.keywords.map((keyword) => keyword.trim()),
    entities: candidate.entities.map((entity) => ({
      name: entity.name.trim(),
      type: entity.type.trim()
    }))
  };
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function isEntity(value) {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    isNonEmptyString(value.name) &&
    isNonEmptyString(value.type)
  );
}

function stripCodeFences(input) {
  if (!input.startsWith("```")) {
    return input;
  }

  return input
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
}

function normalizeContentType(contentType) {
  if (typeof contentType !== "string") {
    return null;
  }

  return contentType.split(";", 1)[0]?.trim().toLowerCase() ?? null;
}
