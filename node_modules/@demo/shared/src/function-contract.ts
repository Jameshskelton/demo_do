export interface ProcessObjectInput {
  job_id: string;
  bucket: string;
  key: string;
  etag?: string;
  content_type?: string;
  model_id: string;
  result_bucket: string;
  result_prefix: string;
  output_schema_version: "v1";
}

export interface TokenUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export interface ProcessObjectSuccess {
  ok: true;
  job_id: string;
  status: "succeeded";
  model_id: string;
  result_key: string;
  result_meta_key: string;
  usage?: TokenUsage;
}

export interface ProcessObjectFailure {
  ok: false;
  job_id: string;
  status: "failed";
  error_code: string;
  error_message: string;
  retryable: boolean;
  details?: Record<string, unknown> | null;
}

export type ProcessObjectResult = ProcessObjectSuccess | ProcessObjectFailure;
