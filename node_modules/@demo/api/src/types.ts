import type { createJobsService } from "./services/jobs.js";
import type { createUploadsService } from "./services/uploads.js";

export type ReturnTypeOfCreateJobsService = ReturnType<typeof createJobsService>;
export type ReturnTypeOfCreateUploadsService = ReturnType<typeof createUploadsService>;
