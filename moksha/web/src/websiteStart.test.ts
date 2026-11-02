import { afterEach, expect, it, vi } from "vitest";
import {
  awaitWebsiteStart,
  closeWebsiteStart,
  confirmWebsiteStart,
  subscribeWebsiteStart,
  websiteStartReceived,
  websiteStartSnapshot,
} from "./websiteStart";

class Refused extends Error {}

function hold(overrides: Partial<Parameters<typeof start>[0]> = {}) {
  const listeners = new Set<() => void>();
  const controller = new AbortController();
  const options = {
    funded: () => true as boolean | null,
    checkAmount: vi.fn(),
    addresses: () => "addresses",
    begin: vi.fn(async (_: string) => {}),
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
  listeners,
  signal,
}: {
  funded: () => boolean | null;
  checkAmount: () => void;
  addresses: () => string;
  begin: (addresses: string) => Promise<void>;
  listeners: Set<() => void>;
  signal: AbortSignal;
}) {
  return awaitWebsiteStart({
    origin: "https://site.test",
    lockSats: 1_000,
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
    refused: (message) => new Refused(message),
  });
}

const settled = () => new Promise((resolve) => setTimeout(resolve));

afterEach(() => {
  const current = websiteStartSnapshot();
  if (current !== null) void current.close();
});

it("always asks first, and a funded wallet starts straight after", async () => {
  const held = hold();
  await settled();
  expect(websiteStartSnapshot()?.step).toBe("details");
  expect(held.begin).not.toHaveBeenCalled();

  await websiteStartSnapshot()!.confirm();
  await held.result;
  expect(held.begin).toHaveBeenCalledWith("addresses");
  expect(websiteStartSnapshot()).toBeNull();
});

it("reads the addresses at the moment of the answer", async () => {
  let addresses = "before";
  const held = hold({ addresses: () => addresses });
  await settled();
  addresses = "at the answer";
  await websiteStartSnapshot()!.confirm();
  addresses = "after";
  await held.result;
  expect(held.begin).toHaveBeenCalledWith("at the answer");
});

it("opens the deposit for a short wallet and starts when it is funded", async () => {
  let funded = false;
  const held = hold({ funded: () => funded });
  await settled();
  await websiteStartSnapshot()!.confirm();
  await settled();

  expect(websiteStartSnapshot()?.step).toBe("deposit");
  expect(held.checkAmount).toHaveBeenCalledTimes(1);
  expect(held.begin).not.toHaveBeenCalled();

  funded = true;
  held.notify();
  await held.result;
  expect(held.checkAmount).toHaveBeenCalledTimes(2);
  expect(held.begin).toHaveBeenCalled();
});

it("does not open a deposit for an amount the maker refuses", async () => {
  const held = hold({
    funded: () => false,
    checkAmount: () => {
      throw new Refused("The maker refused");
    },
  });
  await settled();
  await websiteStartSnapshot()!.confirm();
  await expect(held.result).rejects.toThrow("The maker refused");
  expect(websiteStartSnapshot()).toBeNull();
});

it("refuses a funded start when the maker's terms moved during the deposit", async () => {
  let funded = false;
  const checkAmount = vi.fn();
  const held = hold({ funded: () => funded, checkAmount });
  await settled();
  await websiteStartSnapshot()!.confirm();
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
  await websiteStartSnapshot()!.confirm();
  await settled();
  expect(websiteStartSnapshot()?.step).toBe("checking");
  expect(held.begin).not.toHaveBeenCalled();

  funded = false;
  held.notify();
  await settled();
  expect(websiteStartSnapshot()?.step).toBe("deposit");
});

it("tells the website when the person closes it, at any step before the start", async () => {
  const details = hold();
  await settled();
  await websiteStartSnapshot()!.close();
  await expect(details.result).rejects.toThrow(Refused);

  const deposit = hold({ funded: () => false });
  await settled();
  await websiteStartSnapshot()!.confirm();
  await settled();
  await websiteStartSnapshot()!.close();
  await expect(deposit.result).rejects.toThrow(Refused);
  expect(deposit.begin).not.toHaveBeenCalled();
});

it("settles on disconnect, with no message for the website to read", async () => {
  const held = hold();
  await settled();
  held.controller.abort();
  const error = await held.result.catch((reason: unknown) => reason);
  expect(error).toBeInstanceOf(Error);
  expect(error).not.toBeInstanceOf(Refused);
  expect(websiteStartSnapshot()).toBeNull();
});

it("holds one start at a time", async () => {
  const held = hold();
  await settled();
  await expect(hold().result).rejects.toThrow("holding another swap");
  expect(websiteStartSnapshot()).not.toBeNull();
  await websiteStartSnapshot()!.close();
  await held.result.catch(() => {});
});

it("binds answers to their ID, and the first answer wins", async () => {
  const held = hold({ funded: () => false });
  await settled();
  const { id } = websiteStartSnapshot()!;
  expect(() => confirmWebsiteStart("stale")).toThrow();
  expect(() => closeWebsiteStart("stale")).toThrow();

  confirmWebsiteStart(id);
  expect(() => confirmWebsiteStart(id)).toThrow();
  await settled();
  expect(websiteStartSnapshot()?.step).toBe("deposit");
  closeWebsiteStart(id);
  await held.result.catch(() => {});
});

it("stays held until the engine has the start, and cannot be closed then", async () => {
  let finish!: () => void;
  const begin = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
  const held = hold({ begin });
  await settled();
  await websiteStartSnapshot()!.confirm();
  await settled();

  expect(websiteStartSnapshot()?.step).toBe("starting");
  await expect(websiteStartSnapshot()!.close()).rejects.toThrow();
  finish();
  await held.result;
  expect(websiteStartSnapshot()).toBeNull();
});

it("updates a wallet tab's copy when the step changes under one ID", () => {
  const seen: (string | undefined)[] = [];
  const stop = subscribeWebsiteStart(() =>
    seen.push(websiteStartSnapshot()?.step),
  );
  const answer = async () => {};
  const request = { id: "start", origin: "https://site.test", lockSats: 1 };
  websiteStartReceived({ ...request, step: "details" }, answer, answer);
  websiteStartReceived({ ...request, step: "details" }, answer, answer);
  websiteStartReceived({ ...request, step: "deposit" }, answer, answer);
  websiteStartReceived(null, answer, answer);
  stop();
  expect(seen).toEqual(["details", "deposit", undefined]);
});
