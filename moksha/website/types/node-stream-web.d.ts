declare module "node:stream/web" {
  export type ReadableStream<R = unknown> = globalThis.ReadableStream<R>;
}
