import { extensionApi } from "@/shared/lib/extensionApi";

export type Message = {
  id: number;
  role: "user" | "developer";
  kind: "text" | "request" | "report" | "decline" | "log";
  body: string;
  created: number;
  reply: number | null;
  size: number | null;
};

const tokenKey = "moksha:support:token";
const chunkSize = 4 * 1024 ** 2;
const maxSize = 4 * 1024 ** 3;

const communications = "personalCommunications";
const diagnostics = "technicalAndInteraction";

export function allowChat() {
  return extensionApi().permissions.request({
    data_collection: [communications],
  });
}

async function allowDiagnostics() {
  if (
    !(await extensionApi().permissions.request({
      data_collection: [diagnostics],
    }))
  )
    throw new Error("Permission to share diagnostic data was declined.");
}

export async function history(after: number): Promise<Message[]> {
  if (!Number.isSafeInteger(after) || after < 0)
    throw new Error("Invalid support history cursor.");
  const page = await request(await token(), `/messages?after=${after}`);
  if (!Array.isArray(page) || page.length > 50) throw invalidResponse();
  return page.map((item) => {
    if (!isMessage(item) || item.id <= after) throw invalidResponse();
    after = item.id;
    return item;
  });
}

export async function send(
  kind: "text" | "report" | "decline",
  body: string,
  reply?: number,
): Promise<void> {
  if (
    !validBody(body) ||
    !["text", "report", "decline"].includes(kind) ||
    (kind === "decline" && reply === undefined) ||
    (reply !== undefined && (kind === "text" || !positive(reply)))
  )
    throw new Error("Invalid support message.");
  if (kind === "report") await allowDiagnostics();
  await request(
    await token(),
    "/messages",
    JSON.stringify({ key: randomHex(16), kind, body, reply: reply ?? null }),
    undefined,
    kind === "report",
  );
}

export async function upload(
  file: File,
  progress: (sent: number) => void,
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  const size = file.size;
  if (!positive(size) || size > maxSize)
    throw new Error("Choose a nonempty log file up to 4 GiB.");
  await allowDiagnostics();
  const secret = await token();
  const path = `/logs/${randomHex(16)}`;
  for (let start = 0; start < size; start += chunkSize) {
    const end = Math.min(start + chunkSize, size);
    const chunk = file.slice(start, end);
    await request(secret, `${path}/${start / chunkSize}`, chunk, signal);
    progress(end);
  }
  await request(secret, path, JSON.stringify({ size }), signal);
}

async function token(): Promise<string> {
  return navigator.locks.request(tokenKey, async () => {
    const local = extensionApi().storage.local;
    const saved = (await local.get(tokenKey))[tokenKey];
    if (saved === undefined) {
      const secret = randomHex(32);
      await local.set({ [tokenKey]: secret });
      return secret;
    }
    if (typeof saved !== "string" || !/^[a-f0-9]{64}$/.test(saved))
      throw new Error("Invalid saved support credentials.");
    return saved;
  });
}

function randomHex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

async function request(
  secret: string,
  path: string,
  body?: string | Blob,
  signal?: AbortSignal,
  diagnostic = path.startsWith("/logs/"),
): Promise<unknown> {
  const chunk = body instanceof Blob;
  const headers = new Headers({ Authorization: `Bearer ${secret}` });
  if (body !== undefined)
    headers.set(
      "Content-Type",
      chunk ? "application/octet-stream" : "application/json",
    );

  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    const { data_collection } = await extensionApi().permissions.getAll();
    if (
      !data_collection?.includes(communications) ||
      (diagnostic && !data_collection.includes(diagnostics))
    )
      throw new Error("Support permissions have changed.");
    const timeout = AbortSignal.timeout(chunk ? 180_000 : 30_000);
    const response = await fetch(`https://support.eigenwallet.org${path}`, {
      method: chunk ? "PUT" : body === undefined ? "GET" : "POST",
      body,
      headers,
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    }).catch(() => undefined);
    signal?.throwIfAborted();
    if (response?.ok) {
      if (body === undefined && response.status === 200)
        return response.json().catch(() => {
          throw invalidResponse();
        });
      if (body !== undefined && response.status === 204) return;
      throw invalidResponse();
    }
    if (response) {
      void response.body?.cancel();
      if (response.status < 500 && ![408, 429].includes(response.status))
        throw new Error(`Support request rejected (${response.status}).`);
    }
    if (attempt === 2)
      throw new Error("Support is unavailable. Try again later.");
    const delay =
      chunk && response?.status === 429 ? 61_000 : 500 * 2 ** attempt;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", cancel);
        resolve();
      }, delay);
      function cancel() {
        clearTimeout(timer);
        reject(signal?.reason);
      }
      signal?.addEventListener("abort", cancel, { once: true });
    });
  }
}

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function validBody(body: unknown): body is string {
  return (
    typeof body === "string" &&
    body.length <= 32_000 &&
    body.trim() !== "" &&
    !body.includes("\0") &&
    !/[\ud800-\udfff]/u.test(body) &&
    [...body].length <= 16_000
  );
}

function isMessage(value: unknown): value is Message {
  if (!value || typeof value !== "object") return false;
  const { id, role, kind, body, created, reply, size } =
    value as Partial<Message>;
  if (!positive(id) || !positive(created) || typeof body !== "string")
    return false;
  if (reply !== null && (!positive(reply) || reply >= id)) return false;
  if (kind === "log")
    return (
      role === "user" && reply === null && positive(size) && size <= maxSize
    );
  if (size !== null || !validBody(body)) return false;
  if (role === "developer")
    return (kind === "text" || kind === "request") && reply === null;
  if (role !== "user") return false;
  return (
    (kind === "text" && reply === null) ||
    kind === "report" ||
    (kind === "decline" && reply !== null)
  );
}

function invalidResponse() {
  return new Error("Invalid support response.");
}
