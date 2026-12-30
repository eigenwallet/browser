import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const WebSocket = require("ws");

interface RemoteObject {
  value?: unknown;
  description?: string;
  unserializableValue?: string;
}

interface Exception {
  text?: string;
  exception?: RemoteObject;
}

interface Message {
  id?: number;
  method?: string;
  sessionId?: string;
  error?: { message: string };
  result?: unknown;
  params?: {
    type?: string;
    args?: RemoteObject[];
    exceptionDetails?: Exception;
    entry?: { level: string; text: string };
  };
}

export interface Target {
  targetId: string;
  type: string;
  url: string;
}

interface Results {
  "Target.getTargets": { targetInfos: Target[] };
  "Target.createTarget": { targetId: string };
  "Target.attachToTarget": { sessionId: string };
  "Extensions.loadUnpacked": { id: string };
  "Runtime.evaluate": { result?: RemoteObject; exceptionDetails?: Exception };
}

type Result<M extends string> = M extends keyof Results ? Results[M] : unknown;

export type Client = Awaited<ReturnType<typeof connect>>;
export type Session = Awaited<ReturnType<typeof session>>;

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function connect(url: string) {
  const socket = new WebSocket(url, { maxPayload: 512 * 1024 * 1024 });
  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  let id = 0;
  const waiting = new Map<number, (message: Message) => void>();
  const logs = new Map<string, string[]>();
  const line = (sessionId: string | undefined, text: string) => {
    const key = sessionId ?? "browser";
    const lines = logs.get(key) ?? [];
    lines.push(text);
    logs.set(key, lines);
  };
  socket.on("message", (raw: Buffer) => {
    const message: Message = JSON.parse(raw.toString());
    if (message.id !== undefined) {
      const pending = waiting.get(message.id);
      waiting.delete(message.id);
      pending?.(message);
      return;
    }
    const p = message.params ?? {};
    if (message.method === "Runtime.consoleAPICalled") {
      const text = (p.args ?? [])
        .map((a) => a.value ?? a.description ?? a.unserializableValue ?? "")
        .join(" ");
      line(message.sessionId, `[${p.type}] ${text}`);
    } else if (message.method === "Runtime.exceptionThrown") {
      const d = p.exceptionDetails ?? {};
      line(message.sessionId, `[exception] ${d.text ?? ""} ${d.exception?.description ?? ""}`);
    } else if (message.method === "Log.entryAdded" && p.entry) {
      line(message.sessionId, `[${p.entry.level}] ${p.entry.text}`);
    }
  });
  const send = <M extends string>(
    method: M,
    params: object = {},
    sessionId?: string,
  ) =>
    new Promise<Result<M>>((resolve, reject) => {
      const next = ++id;
      waiting.set(next, (message) =>
        message.error ? reject(new Error(`${method}: ${message.error.message}`)) : resolve(message.result as Result<M>),
      );
      socket.send(JSON.stringify({ id: next, method, params, sessionId }));
    });
  return { send, logs, socket, close: (): void => socket.close() };
}

export async function session(client: Client, targetId: string) {
  const { sessionId } = await client.send("Target.attachToTarget", {
    targetId,
    flatten: true,
  });
  await client.send("Runtime.enable", {}, sessionId).catch(() => {});
  await client.send("Log.enable", {}, sessionId).catch(() => {});
  const evaluate = async (
    expression: string,
  ): Promise<{ value?: unknown; error?: string }> => {
    try {
      const result = await client.send(
        "Runtime.evaluate",
        { expression, awaitPromise: true, returnByValue: true },
        sessionId,
      );
      if (result.exceptionDetails)
        return { error: `${result.exceptionDetails.text} ${result.exceptionDetails.exception?.description ?? ""}`.slice(0, 500) };
      return { value: result.result?.value };
    } catch (error) {
      return { error: String(error).slice(0, 500) };
    }
  };
  return { sessionId, evaluate, logs: () => client.logs.get(sessionId) ?? [] };
}
