export class PipelineError extends Error {
  constructor(message, options) {
    super(message);
    this.name = "PipelineError";
    this.code = options.code;
    this.retryable = options.retryable;
    this.details = options.details ?? null;
  }
}

export function toProcessObjectFailure(jobId, error) {
  if (error instanceof PipelineError) {
    return {
      ok: false,
      job_id: jobId,
      status: "failed",
      error_code: error.code,
      error_message: error.message,
      retryable: error.retryable,
      details: error.details
    };
  }

  return {
    ok: false,
    job_id: jobId,
    status: "failed",
    error_code: "PIPELINE_UNHANDLED_ERROR",
    error_message: error instanceof Error ? error.message : "Unknown pipeline error.",
    retryable: true,
    details: null
  };
}
