export const ingestJobStatuses = [
  "pending_upload",
  "uploaded",
  "queued",
  "processing",
  "succeeded",
  "failed"
] as const;

export type IngestJobStatus = (typeof ingestJobStatuses)[number];

export interface IngestJobRecord {
  id: string;
  sourceBucket: string;
  sourceKey: string;
  sourceEtag: string | null;
  sourceContentType: string | null;
  sourceSizeBytes: number | null;
  triggerSource: string;
  status: IngestJobStatus;
  modelId: string;
  functionActivationId: string | null;
  promptPayload: Record<string, unknown> | null;
  resultBucket: string | null;
  resultKey: string | null;
  resultMetaKey: string | null;
  responseSummary: Record<string, unknown> | null;
  errorCode: string | null;
  errorMessage: string | null;
  attemptCount: number;
  queuedAt: string | null;
  processingStartedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateIngestJobInput {
  id?: string;
  sourceBucket: string;
  sourceKey: string;
  sourceEtag?: string | null;
  sourceContentType?: string | null;
  sourceSizeBytes?: number | null;
  triggerSource?: string;
  status?: IngestJobStatus;
  modelId: string;
  promptPayload?: Record<string, unknown> | null;
  resultBucket?: string | null;
}

export interface UpdateIngestJobInput {
  sourceEtag?: string | null;
  sourceContentType?: string | null;
  sourceSizeBytes?: number | null;
  status?: IngestJobStatus;
  functionActivationId?: string | null;
  promptPayload?: Record<string, unknown> | null;
  resultBucket?: string | null;
  resultKey?: string | null;
  resultMetaKey?: string | null;
  responseSummary?: Record<string, unknown> | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  attemptCount?: number;
  queuedAt?: string | Date | null;
  processingStartedAt?: string | Date | null;
  completedAt?: string | Date | null;
}

export interface CreateIngestJobEventInput {
  jobId: string;
  eventType: string;
  payload?: Record<string, unknown> | null;
}

export interface IngestJobEventRecord {
  id: number;
  jobId: string;
  eventType: string;
  payload: Record<string, unknown> | null;
  createdAt: string;
}
