export const DEFAULT_ALLOWED_CONTENT_TYPES = [
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json"
] as const;

export const DEFAULT_MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

export function normalizeContentType(contentType: string | null | undefined) {
  if (!contentType) {
    return null;
  }

  const [baseType] = contentType.split(";", 1);
  const normalized = baseType?.trim().toLowerCase();

  return normalized && normalized.length > 0 ? normalized : null;
}

export function parseAllowedContentTypes(value: string | readonly string[] | null | undefined) {
  const rawValues = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  const normalized = rawValues
    .map((entry) => normalizeContentType(entry))
    .filter((entry): entry is string => entry !== null);

  return normalized.length > 0 ? [...new Set(normalized)] : [...DEFAULT_ALLOWED_CONTENT_TYPES];
}

export function isAllowedContentType(
  contentType: string | null | undefined,
  allowedContentTypes: readonly string[]
) {
  const normalized = normalizeContentType(contentType);

  if (!normalized) {
    return false;
  }

  return allowedContentTypes.includes(normalized);
}
