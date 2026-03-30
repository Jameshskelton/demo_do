import type { ApiEnv, WorkerEnv } from "../../../../packages/shared/src/env.js";
import type { ProcessObjectInput } from "../../../../packages/shared/src/function-contract.js";

export interface FunctionsConfig {
  baseUrl: string;
  token: string;
  actionName: string;
}

export interface AsyncInvocationResult {
  activationId: string;
  responseBody: unknown;
}

export class FunctionsRequestError extends Error {
  readonly code: string;
  readonly statusCode: number | null;
  readonly retryable: boolean;

  constructor(
    message: string,
    options: {
      code: string;
      statusCode?: number | null;
      retryable: boolean;
    }
  ) {
    super(message);
    this.name = "FunctionsRequestError";
    this.code = options.code;
    this.statusCode = options.statusCode ?? null;
    this.retryable = options.retryable;
  }
}

export interface FunctionsActivationRecord<Result = unknown> {
  activationId: string;
  statusCode: number | null;
  response: {
    status: string | null;
    statusCode: number | null;
    success: boolean | null;
    result: Result | null;
  } | null;
}

export interface PendingActivationLookupResult {
  kind: "pending";
  responseBody: unknown;
}

export interface CompleteActivationLookupResult<Result = unknown> {
  kind: "complete";
  record: FunctionsActivationRecord<Result>;
  responseBody: unknown;
}

export type ActivationLookupResult<Result = unknown> =
  | PendingActivationLookupResult
  | CompleteActivationLookupResult<Result>;

type FunctionsEnvLike =
  | Pick<ApiEnv, "FUNCTIONS_API_BASE_URL" | "FUNCTIONS_API_TOKEN" | "FUNCTIONS_ACTION_NAME">
  | Pick<WorkerEnv, "FUNCTIONS_API_BASE_URL" | "FUNCTIONS_API_TOKEN" | "FUNCTIONS_ACTION_NAME">;

export function getFunctionsConfig(env: FunctionsEnvLike): FunctionsConfig {
  return {
    baseUrl: env.FUNCTIONS_API_BASE_URL,
    token: env.FUNCTIONS_API_TOKEN,
    actionName: env.FUNCTIONS_ACTION_NAME
  };
}

export function createFunctionsService(
  config: FunctionsConfig,
  fetchImpl: typeof fetch = fetch
) {
  return {
    async invokeProcessObjectAsync(input: ProcessObjectInput): Promise<AsyncInvocationResult> {
      const url = buildInvocationUrl(config);
      const { response, responseBody } = await sendAuthorizedJsonRequest(
        url,
        {
          method: "POST",
          body: JSON.stringify(input)
        },
        config.token,
        fetchImpl
      );

      if (!response.ok) {
        throw new FunctionsRequestError(
          `Function invocation failed with status ${response.status}: ${stringifyBody(responseBody)}`,
          {
            code: "FUNCTION_INVOCATION_FAILED",
            statusCode: response.status,
            retryable: isRetryableHttpStatus(response.status)
          }
        );
      }

      const activationId = extractActivationId(responseBody);

      if (!activationId) {
        throw new Error("Function invocation response did not include an activationId.");
      }

      return {
        activationId,
        responseBody
      };
    },

    async getActivationById<Result = unknown>(
      activationId: string
    ): Promise<ActivationLookupResult<Result>> {
      const { response, responseBody } = await sendAuthorizedJsonRequest(
        buildActivationUrl(config, activationId),
        {
          method: "GET"
        },
        config.token,
        fetchImpl
      );

      if (response.status === 404) {
        return {
          kind: "pending",
          responseBody
        };
      }

      if (!response.ok) {
        throw new FunctionsRequestError(
          `Activation lookup failed with status ${response.status}: ${stringifyBody(responseBody)}`,
          {
            code: "FUNCTION_ACTIVATION_LOOKUP_FAILED",
            statusCode: response.status,
            retryable: isRetryableHttpStatus(response.status)
          }
        );
      }

      return {
        kind: "complete",
        record: extractActivationRecord<Result>(responseBody),
        responseBody
      };
    }
  };
}

function buildInvocationUrl(config: FunctionsConfig) {
  const trimmedBaseUrl = config.baseUrl.replace(/\/$/, "");
  return `${trimmedBaseUrl}/${config.actionName}?blocking=false`;
}

function buildActivationUrl(config: FunctionsConfig, activationId: string) {
  const namespaceBaseUrl = config.baseUrl.replace(/\/$/, "").replace(/\/actions$/, "");
  return `${namespaceBaseUrl}/activations/${activationId}`;
}

function buildHeaders(token: string, includeJsonContentType: boolean) {
  return {
    authorization: token,
    ...(includeJsonContentType ? { "content-type": "application/json" } : {})
  };
}

function looksPrefixed(token: string) {
  return /\s/.test(token) || token.startsWith("Basic ") || token.startsWith("Bearer ");
}

async function sendAuthorizedJsonRequest(
  url: string,
  requestInit: {
    method: string;
    body?: string;
  },
  token: string,
  fetchImpl: typeof fetch
) {
  let response: Response;

  try {
    response = await fetchImpl(url, {
      method: requestInit.method,
      headers: buildHeaders(token, requestInit.body !== undefined),
      body: requestInit.body
    });
  } catch (error) {
    throw new FunctionsRequestError(
      error instanceof Error ? error.message : "Functions API request failed.",
      {
        code: "FUNCTIONS_NETWORK_ERROR",
        retryable: true
      }
    );
  }

  if (response.status === 401 && !looksPrefixed(token)) {
    try {
      response = await fetchImpl(url, {
        method: requestInit.method,
        headers: buildHeaders(`Basic ${token}`, requestInit.body !== undefined),
        body: requestInit.body
      });
    } catch (error) {
      throw new FunctionsRequestError(
        error instanceof Error ? error.message : "Functions API request failed.",
        {
          code: "FUNCTIONS_NETWORK_ERROR",
          retryable: true
        }
      );
    }
  }

  const responseBody = await parseResponseBody(response);

  return {
    response,
    responseBody
  };
}

async function parseResponseBody(response: Response) {
  const text = await response.text();

  if (!text) {
    return null;
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function extractActivationId(responseBody: unknown) {
  if (typeof responseBody !== "object" || responseBody === null) {
    return null;
  }

  const candidate = responseBody as {
    activationId?: unknown;
  };

  return typeof candidate.activationId === "string" ? candidate.activationId : null;
}

function extractActivationRecord<Result>(responseBody: unknown): FunctionsActivationRecord<Result> {
  if (typeof responseBody !== "object" || responseBody === null) {
    throw new Error("Activation lookup returned a non-object response body.");
  }

  const candidate = responseBody as {
    activationId?: unknown;
    statusCode?: unknown;
    response?: {
      status?: unknown;
      statusCode?: unknown;
      success?: unknown;
      result?: unknown;
    } | null;
  };

  const activationId = extractActivationId(candidate);

  if (!activationId) {
    throw new Error("Activation lookup response did not include an activationId.");
  }

  return {
    activationId,
    statusCode: toNullableNumber(candidate.statusCode),
    response: candidate.response
      ? {
          status: typeof candidate.response.status === "string" ? candidate.response.status : null,
          statusCode: toNullableNumber(candidate.response.statusCode),
          success:
            typeof candidate.response.success === "boolean"
              ? candidate.response.success
              : null,
          result: (candidate.response.result ?? null) as Result | null
        }
      : null
  };
}

function toNullableNumber(value: unknown) {
  return typeof value === "number" ? value : null;
}

function isRetryableHttpStatus(statusCode: number) {
  return statusCode === 408 || statusCode === 409 || statusCode === 425 || statusCode === 429 || statusCode >= 500;
}

function stringifyBody(value: unknown) {
  if (typeof value === "string") {
    return value;
  }

  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
