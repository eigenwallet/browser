export type EngineQueryStatus =
  | { type: "idle" }
  | { type: "pending"; request_id: string; response_received: boolean }
  | { type: "ready" }
  | { type: "failed"; error: string };

export function idleEngineQuery(): EngineQueryStatus {
  return { type: "idle" };
}

export function failedEngineQuery(error: string): EngineQueryStatus {
  return { type: "failed", error };
}

export function engineQuerySucceeded(
  status: EngineQueryStatus,
  requestId: string,
  missingResponseError: string,
): EngineQueryStatus {
  if (status.type !== "pending" || status.request_id !== requestId) {
    return status;
  }

  return status.response_received
    ? { type: "ready" }
    : { type: "failed", error: missingResponseError };
}

export function engineQueryResponseReceived(
  status: EngineQueryStatus,
): EngineQueryStatus {
  if (status.type !== "pending") {
    return { type: "ready" };
  }

  return { ...status, response_received: true };
}

export function engineQueryFailed(
  status: EngineQueryStatus,
  request: { request_id: string; error: string },
): EngineQueryStatus {
  if (status.type !== "pending" || status.request_id !== request.request_id) {
    return status;
  }

  return { type: "failed", error: request.error };
}
