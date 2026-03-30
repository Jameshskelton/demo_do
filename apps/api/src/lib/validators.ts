import { z } from "zod";

export const createUploadSchema = z.object({
  filename: z.string().trim().min(1).max(255),
  contentType: z.string().trim().min(1).max(255),
  sizeBytes: z.number().int().positive()
});

export const completeUploadSchema = z.object({
  etag: z.string().trim().min(1).optional()
});

