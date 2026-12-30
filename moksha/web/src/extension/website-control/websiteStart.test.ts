import { afterEach, expect, it, vi } from "vitest";
import {
  PRIVATE_ENGINE_ERROR,
  publicEngineError,
} from "@/state/extensionProtocol";
import {
  awaitWebsiteStart,
  backWebsiteStart,
  closeWebsiteStart,
  confirmWebsiteStart,
  endWebsiteStart,
} from "./websiteStart";
import type { WebsiteStartRequest } from "@/protocol/websiteRequests";

let shown: WebsiteStartRequest | null = null;

class Refused extends Error {}

function hold(overrides: Partial<Parameters<typeof start>[0]> = {}) {
  const listeners = new Set<() => void>();
  const controller = new AbortController();
  const options = {
    funded: () => true as boolean | null,
    checkAmount: vi.fn(),
    addresses: () => "addresses",
    begin: vi.fn(async (_: string) => {}),
    busy: () => false,
    ...overrides,
  };
  const result = start({ ...options, listeners, signal: controller.signal });
  result.catch(() => {});
  return {
    ...options,
    result,
    controller,
    notify: () => {
      for (const listener of listeners) listener();
    },
  };
}

function start({
  funded,
  checkAmount,
  addresses,
  begin,
  busy,
  listeners,
  signal,
}: {
  funded: () => boolean | null;
  checkAmount: () => void;
  addresses: () => string;
  begin: (addresses: string) => Promise<void>;
  busy: () => boolean;
  listeners: Set<() => void>;
  signal: AbortSignal;
}) {
  return awaitWebsiteStart({
    origin: "https://site.test",
    privateWindow: false,
    maker: { label: "Site maker", peerId: "12D3KooWSiteMaker" },
    enteredSats: 1_000,
    funded,
    checkAmount,
    addresses,
    start: begin,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    signal,
    focus: async () => {},
    busy,
    refused: (message) => new Refused(message),
    show: (request) => {
      shown = request;
    },
  });
}

const settled = () => new Promise((resolve) => setTimeout(resolve));

afterEach(() => {
  const current = shown;
  if (current !== null) closeWebsiteStart(current.id);
});

it("reads the addresses at the moment of the answer", async () => {
  let addresses = "before";
  const held = hold({ addresses: () => addresses });
  await settled();
  addresses = "at the answer";
  confirmWebsiteStart(shown!.id);
  addresses = "after";
  await held.result;
  expect(held.begin).toHaveBeenCalledWith("at the answer");
});

it("does not open a deposit for an amount the maker refuses", async () => {
  const held = hold({
    funded: () => false,
    checkAmount: () => {
      throw new Refused("The maker refused");
    },
  });
  await settled();
  confirmWebsiteStart(shown!.id);
  await expect(held.result).rejects.toThrow("The maker refused");
  expect(shown).toBeNull();
});

it("refuses a funded start when the maker's terms moved during the deposit", async () => {
  let funded = false;
  const checkAmount = vi.fn();
  const held = hold({ funded: () => funded, checkAmount });
  await settled();
  confirmWebsiteStart(shown!.id);
  await settled();

  checkAmount.mockImplementation(() => {
    throw new Refused("The maker refused");
  });
  funded = true;
  held.notify();
  await expect(held.result).rejects.toThrow("The maker refused");
  expect(held.begin).not.toHaveBeenCalled();
});

it("waits for an unknown wallet balance and does not treat it as funded", async () => {
  let funded: boolean | null = null;
  const held = hold({ funded: () => funded });
  await settled();
  confirmWebsiteStart(shown!.id);
  await settled();
  expect(shown?.step).toBe("checking");
  expect(held.begin).not.toHaveBeenCalled();

  funded = false;
  held.notify();
  await settled();
  expect(shown?.step).toBe("deposit");
});

it("settles on disconnect, with no message for the website to read", async () => {
  const held = hold();
  await settled();
  held.controller.abort();
  const error = await held.result.catch((reason: unknown) => reason);
  expect(error).toBeInstanceOf(Error);
  expect(error).not.toBeInstanceOf(Refused);
  expect(shown).toBeNull();
});

it("holds one start at a time", async () => {
  const held = hold();
  await settled();
  await expect(hold().result).rejects.toThrow("holding another swap");
  expect(shown).not.toBeNull();
  closeWebsiteStart(shown!.id);
  await held.result.catch(() => {});
});

it("refuses a start at once while the engine sets up another swap", async () => {
  const begin = vi.fn(async (_: string) => {});
  await expect(hold({ busy: () => true, begin }).result).rejects.toThrow(
    "holding another swap",
  );
  expect(shown).toBeNull();
  expect(begin).not.toHaveBeenCalled();
});

it("binds answers to their ID, and the first answer wins", async () => {
  const held = hold({ funded: () => false });
  await settled();
  const { id } = shown!;
  expect(() => confirmWebsiteStart("stale")).toThrow();
  expect(() => closeWebsiteStart("stale")).toThrow();

  confirmWebsiteStart(id);
  expect(() => confirmWebsiteStart(id)).toThrow();
  await settled();
  expect(shown?.step).toBe("deposit");
  closeWebsiteStart(id);
  await held.result.catch(() => {});
});

it("stays held until the engine has the start, and cannot be closed then", async () => {
  let finish!: () => void;
  const begin = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
  const held = hold({ begin });
  await settled();
  confirmWebsiteStart(shown!.id);
  await settled();

  expect(shown?.step).toBe("starting");
  expect(() => closeWebsiteStart(shown!.id)).toThrow();
  finish();
  await held.result;
  expect(shown).toBeNull();
});

it("ends a held start when the engine stops, with no reason for the website", async () => {
  const held = hold({ funded: () => false });
  await settled();
  confirmWebsiteStart(shown!.id);
  await settled();
  expect(shown?.step).toBe("deposit");

  endWebsiteStart();

  const error = await held.result.catch((failure: unknown) => failure);
  expect(error).toBeInstanceOf(Error);
  expect(error).not.toBeInstanceOf(Refused);
  expect(publicEngineError(String(error))).toBe(PRIVATE_ENGINE_ERROR);
  expect(held.begin).not.toHaveBeenCalled();
  expect(shown).toBeNull();
});

it("goes from the deposit back to the addresses, and starts with the new answer", async () => {
  let funded = false;
  let chosen = "first";
  const held = hold({ funded: () => funded, addresses: () => chosen });
  await vi.waitFor(() => expect(shown?.step).toBe("details"));
  const id = shown!.id;
  expect(() => backWebsiteStart(id)).toThrow();

  confirmWebsiteStart(id);
  await vi.waitFor(() => expect(shown?.step).toBe("deposit"));
  expect(() => backWebsiteStart("stale")).toThrow();
  backWebsiteStart(id);
  await vi.waitFor(() => expect(shown?.step).toBe("details"));
  expect(shown?.id).toBe(id);
  expect(() => backWebsiteStart(id)).toThrow();

  funded = true;
  held.notify();
  expect(held.begin).not.toHaveBeenCalled();

  chosen = "second";
  confirmWebsiteStart(id);
  await held.result;
  expect(held.begin).toHaveBeenCalledTimes(1);
  expect(held.begin).toHaveBeenCalledWith("second");
});

it("stops checking funding when the user leaves the deposit step", async () => {
  const funded = vi.fn(() => false);
  const held = hold({ funded });
  await settled();
  const id = shown!.id;

  for (let visit = 0; visit < 3; visit++) {
    confirmWebsiteStart(id);
    await settled();
    expect(shown?.step).toBe("deposit");
    funded.mockClear();
    held.notify();
    expect(funded).toHaveBeenCalledTimes(1);

    backWebsiteStart(id);
    await settled();
    expect(shown?.step).toBe("details");
    funded.mockClear();
    held.notify();
    expect(funded).not.toHaveBeenCalled();
  }
  expect(held.begin).not.toHaveBeenCalled();
});
