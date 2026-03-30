import { buildChatMessages } from "./prompt.js";
import { PipelineError } from "./errors.js";

const requestRetryDelaysMs = [250, 1000];

export function createGradientClient(env, fetchImpl = fetch) {
  const baseUrl = env.GRADIENT_BASE_URL.replace(/\/$/, "");
  const apiStyle = resolveApiStyle(env.GRADIENT_API_STYLE, env.GRADIENT_MODEL_ID);

  return {
    async generateStructuredSummary(promptPayload, overrides = {}) {
      const modelId = overrides.modelId ?? env.GRADIENT_MODEL_ID;
      const mode = resolveApiStyle(env.GRADIENT_API_STYLE, modelId ?? env.GRADIENT_MODEL_ID);
      const payload =
        mode === "responses"
          ? buildResponsesRequest(modelId, promptPayload)
          : buildChatCompletionsRequest(modelId, promptPayload);
      const endpoint = mode === "responses" ? "/responses" : "/chat/completions";
      const responseBody = await sendGradientRequestWithRetry(
        `${baseUrl}${endpoint}`,
        payload,
        env.MODEL_ACCESS_KEY,
        fetchImpl
      );

      const content =
        mode === "responses"
          ? extractTextFromResponsesApi(responseBody)
          : extractTextFromChatCompletionsApi(responseBody);

      return {
        mode,
        content,
        rawResponse: responseBody,
        usage: extractUsage(mode, responseBody),
        modelId
      };
    }
  };
}

function resolveApiStyle(preferredStyle, modelId) {
  if (preferredStyle && preferredStyle !== "auto") {
    return preferredStyle;
  }

  if (typeof modelId === "string" && modelId.startsWith("openai-")) {
    return "responses";
  }

  return "chat_completions";
}

function buildChatCompletionsRequest(modelId, promptPayload) {
  return {
    model: modelId,
    messages: buildChatMessages(promptPayload),
    temperature: 0.1,
    max_completion_tokens: 800
  };
}

function buildResponsesRequest(modelId, promptPayload) {
  const instructions =
    "You extract structured summaries from documents. Return valid JSON only. Do not use markdown fences. The JSON must exactly include: title (string), summary (string), keywords (array of strings), entities (array of {name,type}).";

  return {
    model: modelId,
    input: `${instructions}\n\n${JSON.stringify(promptPayload)}`,
    max_output_tokens: 800,
    temperature: 0.1,
    stream: false
  };
}

async function parseResponseBody(response) {
  const text = await response.text();

  if (!text) {
    return null;
  }

  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function sendGradientRequestWithRetry(url, payload, modelAccessKey, fetchImpl) {
  let lastError = null;

  for (let attempt = 0; attempt <= requestRetryDelaysMs.length; attempt += 1) {
    try {
      const response = await fetchImpl(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${modelAccessKey}`,
          "content-type": "application/json"
        },
        body: JSON.stringify(payload)
      });
      const responseBody = await parseResponseBody(response);

      if (response.ok) {
        return responseBody;
      }

      const retryable = isRetryableStatus(response.status);

      if (retryable && attempt < requestRetryDelaysMs.length) {
        await delay(requestRetryDelaysMs[attempt]);
        continue;
      }

      throw new PipelineError(
        `Gradient inference failed with status ${response.status}: ${stringify(responseBody)}`,
        {
          code: buildGradientHttpErrorCode(response.status),
          retryable,
          details:
            responseBody && typeof responseBody === "object"
              ? responseBody
              : {
                  response: stringify(responseBody)
                }
        }
      );
    } catch (error) {
      if (error instanceof PipelineError) {
        throw error;
      }

      lastError = error;

      if (attempt < requestRetryDelaysMs.length) {
        await delay(requestRetryDelaysMs[attempt]);
        continue;
      }
    }
  }

  throw new PipelineError(
    lastError instanceof Error ? lastError.message : "Gradient request failed.",
    {
      code: "GRADIENT_NETWORK_ERROR",
      retryable: true
    }
  );
}

function extractTextFromChatCompletionsApi(responseBody) {
  const content = responseBody?.choices?.[0]?.message?.content;

  if (typeof content !== "string" || content.trim() === "") {
    throw new Error("Gradient chat completions response did not include assistant content.");
  }

  return content;
}

function extractTextFromResponsesApi(responseBody) {
  const output = Array.isArray(responseBody?.output) ? responseBody.output : [];
  const texts = [];

  for (const item of output) {
    const content = Array.isArray(item?.content) ? item.content : [];

    for (const part of content) {
      if (
        part &&
        typeof part === "object" &&
        typeof part.text === "string" &&
        (part.type === "output_text" || part.type === "text")
      ) {
        texts.push(part.text);
      }
    }
  }

  if (texts.length === 0) {
    throw new Error("Gradient responses API did not include output text.");
  }

  return texts.join("\n").trim();
}

function extractUsage(mode, responseBody) {
  if (!responseBody || typeof responseBody !== "object") {
    return null;
  }

  const usage = responseBody.usage;

  if (!usage || typeof usage !== "object") {
    return null;
  }

  if (mode === "responses") {
    return {
      prompt_tokens: numberOrNull(usage.input_tokens),
      completion_tokens: numberOrNull(usage.output_tokens),
      total_tokens: numberOrNull(usage.total_tokens)
    };
  }

  return {
    prompt_tokens: numberOrNull(usage.prompt_tokens),
    completion_tokens: numberOrNull(usage.completion_tokens),
    total_tokens: numberOrNull(usage.total_tokens)
  };
}

function numberOrNull(value) {
  return typeof value === "number" ? value : null;
}

function buildGradientHttpErrorCode(status) {
  return `GRADIENT_HTTP_${status}`;
}

function isRetryableStatus(status) {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function stringify(value) {
  if (typeof value === "string") {
    return value;
  }

  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function delay(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
