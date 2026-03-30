const apiBaseUrl = process.env.SMOKE_TEST_API_BASE_URL?.replace(/\/$/, "");
const timeoutMs = Number(process.env.SMOKE_TEST_TIMEOUT_MS ?? "60000");

if (!apiBaseUrl) {
  throw new Error("Missing SMOKE_TEST_API_BASE_URL.");
}

const healthResponse = await fetch(`${apiBaseUrl}/healthz`);

if (!healthResponse.ok) {
  throw new Error(`Health check failed with status ${healthResponse.status}.`);
}

const createResponse = await fetch(`${apiBaseUrl}/v1/uploads`, {
  method: "POST",
  headers: {
    "content-type": "application/json"
  },
  body: JSON.stringify({
    filename: "smoke-test.txt",
    contentType: "text/plain",
    sizeBytes: 35
  })
});

if (!createResponse.ok) {
  throw new Error(`Upload session creation failed with status ${createResponse.status}.`);
}

const created = (await createResponse.json()) as {
  jobId: string;
  uploadUrl: string;
  uploadHeaders: Record<string, string>;
};

const uploadResponse = await fetch(created.uploadUrl, {
  method: "PUT",
  headers: created.uploadHeaders,
  body: "Smoke test upload for DigitalOcean MVP"
});

if (!uploadResponse.ok) {
  throw new Error(`Upload to presigned URL failed with status ${uploadResponse.status}.`);
}

const completeResponse = await fetch(`${apiBaseUrl}/v1/uploads/${created.jobId}/complete`, {
  method: "POST",
  headers: {
    "content-type": "application/json"
  },
  body: JSON.stringify({})
});

if (!completeResponse.ok) {
  throw new Error(`Upload completion failed with status ${completeResponse.status}.`);
}

const completed = (await completeResponse.json()) as {
  activationId: string;
  status: string;
};

const startedAt = Date.now();
let finalJob: Record<string, unknown> | null = null;

while (Date.now() - startedAt < timeoutMs) {
  const jobResponse = await fetch(`${apiBaseUrl}/v1/jobs/${created.jobId}`);

  if (!jobResponse.ok) {
    throw new Error(`Job status fetch failed with status ${jobResponse.status}.`);
  }

  const job = (await jobResponse.json()) as {
    status: string;
  };

  finalJob = job;

  if (job.status === "succeeded" || job.status === "failed") {
    break;
  }

  await new Promise((resolve) => setTimeout(resolve, 2000));
}

if (!finalJob) {
  throw new Error("Smoke test did not return a final job payload.");
}

console.log(
  JSON.stringify(
    {
      health: "ok",
      jobId: created.jobId,
      activationId: completed.activationId,
      finalJob
    },
    null,
    2
  )
);
