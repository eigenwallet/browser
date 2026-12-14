import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { supportAuthorization } from "@/engine-client/supportPeer";
import { allowChat, history, send, upload } from "./api";

const fetchMock =
  vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
vi.mock("@/engine-client/supportPeer", () => ({
  supportAuthorization: vi.fn(),
}));
const signal = new AbortController().signal;
const permissions = ["personalCommunications", "personallyIdentifyingInfo"];
const requestPermission = vi.fn();
const origin = "https://support.eigenwallet.org";
const chunk = 4 * 1024 ** 2;
const success = () => new Response(null, { status: 204 });
const request = {
  id: 2,
  role: "developer",
  kind: "request",
  body: "Share a health report?",
  created: 1700000000,
  reply: null,
  size: null,
};

beforeEach(() => {
  vi.mocked(supportAuthorization)
    .mockReset()
    .mockImplementation(
      async (peer) =>
        `Signed ${peer} ${vi.mocked(supportAuthorization).mock.calls.length}`,
    );
  requestPermission.mockReset().mockResolvedValue(true);
  vi.stubGlobal("browser", {
    permissions: {
      request: requestPermission,
      getAll: async () => ({
        data_collection: [...permissions, "technicalAndInteraction"],
      }),
    },
  });
  vi.stubGlobal("fetch", fetchMock.mockReset());
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("requests chat permissions and signs each request for the wallet", async () => {
  fetchMock
    .mockResolvedValueOnce(Response.json([request]))
    .mockResolvedValueOnce(success());
  expect(await history("peer", 1, signal)).toEqual([request]);
  await allowChat();
  expect(requestPermission).toHaveBeenCalledWith({
    data_collection: permissions,
  });
  await send("peer", "decline", "No thanks", 2);
  const [[url, read], [writeUrl, write]] = fetchMock.mock.calls;
  expect(url).toBe(origin + "/messages?after=1");
  expect(writeUrl).toBe(origin + "/messages");
  expect(read.method).toBe("GET");
  expect(write.method).toBe("POST");
  for (const [index, init] of [read, write].entries()) {
    expect(new Headers(init.headers).get("Authorization")).toBe(
      `Signed peer ${index + 1}`,
    );
    expect(init).toMatchObject({
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
    });
  }
  expect(JSON.parse(String(write.body))).toEqual({
    key: expect.stringMatching(/^[a-f0-9]{32}$/),
    body: "No thanks",
    kind: "decline",
    reply: 2,
  });
});

it("rejects invalid input before opening a thread", async () => {
  await expect(history("peer", -1, signal)).rejects.toThrow();
  await expect(send("peer", "text", " ")).rejects.toThrow();
  await expect(send("peer", "text", "a".repeat(16001))).rejects.toThrow();
  await expect(send("peer", "text", "hello", 1)).rejects.toThrow();
  await expect(send("peer", "decline", "no")).rejects.toThrow();
  await expect(send("peer", "report", "{}", 0)).rejects.toThrow();
  const file = { size: 4 * 1024 ** 3 + 1 } as File;
  await expect(
    upload("peer", file, vi.fn(), new AbortController().signal),
  ).rejects.toThrow();
  expect(supportAuthorization).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
});

it("fails closed when the active wallet changes", async () => {
  vi.mocked(supportAuthorization).mockRejectedValueOnce(
    new Error("wallet changed"),
  );
  await expect(history("peer", 0, signal)).rejects.toThrow("wallet changed");
  expect(fetchMock).not.toHaveBeenCalled();
});

it("requires identifying information permission even for polling", async () => {
  vi.stubGlobal("browser", {
    permissions: {
      getAll: async () => ({
        data_collection: ["personalCommunications", "technicalAndInteraction"],
      }),
    },
  });
  await expect(history("peer", 0, signal)).rejects.toThrow("permissions");
  expect(fetchMock).not.toHaveBeenCalled();
});

it("rejects repeated IDs, spoofed requests and oversized pages", async () => {
  for (const page of [
    [request, request],
    [{ ...request, role: "user" }],
    [{ ...request, kind: "script" }],
    Array.from({ length: 51 }, (_, i) => ({ ...request, id: i + 1 })),
  ]) {
    fetchMock.mockResolvedValueOnce(Response.json(page));
    await expect(history("peer", 0, signal)).rejects.toThrow(
      "Invalid support response",
    );
  }
});

it("reuses the message key on transient failures", async () => {
  vi.useFakeTimers();
  fetchMock
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(success());
  const sent = send("peer", "report", "{}");
  await vi.runAllTimersAsync();
  await sent;
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(vi.mocked(supportAuthorization).mock.calls).toEqual([
    ["peer"],
    ["peer"],
    ["peer"],
  ]);
  expect(new Set(fetchMock.mock.calls.map(([, init]) => init.body)).size).toBe(
    1,
  );
});

it("does not retry or display a server rejection body", async () => {
  fetchMock.mockResolvedValueOnce(new Response("private", { status: 403 }));
  await expect(history("peer", 0, signal)).rejects.toThrow(
    "Support request rejected (403).",
  );
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("sends unnamed chunks and commits only the size", async () => {
  fetchMock.mockImplementation(async () => success());
  const file = new File([new Uint8Array(chunk + 5)], "private.log");
  const progress = vi.fn();
  await upload("peer", file, progress, new AbortController().signal);
  const [[first, a], [second, b], [path, finish]] = fetchMock.mock.calls;
  expect(path.startsWith(origin + "/logs/")).toBe(true);
  expect(path.slice(origin.length)).toMatch(/^\/logs\/[a-f0-9]{32}$/);
  expect([first, second]).toEqual([path + "/0", path + "/1"]);
  expect([a.method, b.method, finish.method]).toEqual(["PUT", "PUT", "POST"]);
  expect(a.body).not.toBeInstanceOf(File);
  expect((a.body as Blob).size).toBe(chunk);
  expect((b.body as Blob).size).toBe(5);
  expect(finish.body).toBe(JSON.stringify({ size: file.size }));
  expect(vi.mocked(supportAuthorization).mock.calls).toEqual([
    ["peer"],
    ["peer"],
    ["peer"],
  ]);
  expect(progress.mock.calls).toEqual([[chunk], [file.size]]);
});

it("does not finalize an aborted upload", async () => {
  fetchMock.mockResolvedValueOnce(success());
  const controller = new AbortController();
  const file = new File(["test"], "private.log");
  await expect(
    upload("peer", file, () => controller.abort(), controller.signal),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("waits out the PUT rate limit and retries the same chunk", async () => {
  vi.useFakeTimers();
  fetchMock
    .mockResolvedValueOnce(new Response(null, { status: 429 }))
    .mockImplementation(async () => success());
  const file = new File(["test"], "private.log");
  const pending = upload("peer", file, vi.fn(), new AbortController().signal);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  await vi.runAllTimersAsync();
  await pending;
  const [first, retry] = fetchMock.mock.calls;
  expect(first[0]).toBe(retry[0]);
  expect(first[1].body).toBe(retry[1].body);
});

it("stops a log upload when Firefox permission is revoked", async () => {
  const permissions = {
    request: async () => true,
    getAll: async () => ({
      data_collection: ["personalCommunications", "personallyIdentifyingInfo"],
    }),
  };
  vi.stubGlobal("browser", {
    permissions,
  });
  await expect(
    upload(
      "peer",
      new File(["test"], "log"),
      vi.fn(),
      new AbortController().signal,
    ),
  ).rejects.toThrow("permissions");
  expect(fetchMock).not.toHaveBeenCalled();
});
