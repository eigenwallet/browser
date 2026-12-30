export const ENGINE_FRAME_PAGE = "engine-frame.html";
export const ENGINE_FRAME_SCRIPT = "engine-frame.js";

export interface EngineFrameStart {
  workerUrl: string;
}

export type FrameMessage =
  | { ping: true }
  | { pong: true }
  | { data: unknown }
  | { workerError: string }
  | { workerMessageError: true };

export type HostRequest = { id: number } & (
  | { fetch: FetchRequest }
  | { sha256: BufferSource }
);

export type HostMessage = HostRequest | { abort: number } | { ack: number };

export interface FetchRequest {
  url: string;
  method: string;
  headers: [string, string][];
  body: ArrayBuffer | null;
  cache: RequestCache;
  redirect: RequestRedirect;
}

export interface FetchResponse {
  url: string;
  status: number;
  statusText: string;
  headers: [string, string][];
}

export type HostReply = { id: number } & (
  | { response: FetchResponse }
  | { chunk: Uint8Array<ArrayBuffer> }
  | { end: true }
  | { digest: ArrayBuffer }
  | { error: string }
);
