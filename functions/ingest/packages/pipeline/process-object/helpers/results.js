export function buildResultKeys(jobId, prefix = "results/") {
  const normalizedPrefix = prefix.endsWith("/") ? prefix : `${prefix}/`;

  return {
    responseKey: `${normalizedPrefix}${jobId}/response.json`,
    metaKey: `${normalizedPrefix}${jobId}/meta.json`
  };
}

export function buildMetaPayload({
  input,
  sourceObject,
  promptPayload,
  processedAt,
  usage,
  rawModelOutput,
  gradientMode
}) {
  return {
    job_id: input.job_id,
    processed_at: processedAt,
    status: "succeeded",
    model_id: input.model_id,
    gradient_mode: gradientMode,
    source: {
      bucket: input.bucket,
      key: input.key,
      etag: sourceObject.etag ?? input.etag ?? null,
      content_type: sourceObject.contentType ?? input.content_type ?? null,
      size_bytes: sourceObject.sizeBytes
    },
    prompt_payload: promptPayload,
    raw_model_output: rawModelOutput,
    usage
  };
}
