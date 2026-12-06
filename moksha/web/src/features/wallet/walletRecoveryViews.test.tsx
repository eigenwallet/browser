// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { SnackbarProvider } from "notistack";
import { configureHost, type Host } from "gui-shared/host";
import { rpcReducer } from "gui-shared/store";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getSeedPhrase } from "@/engine-client/engine";
import { walletReady, walletSlice } from "@/state/walletSlice";
import { WalletRecoveryView } from "./walletRecoveryViews";

const SEED =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

vi.mock("@/engine-client/engine", () => ({ getSeedPhrase: vi.fn() }));

const copyToClipboard = vi.fn(async (_content: string) => {});
configureHost({ copyToClipboard } as unknown as Host);

const wordsInPage = () =>
  SEED.split(" ").some((word) => document.body.innerHTML.includes(word));

function nextSeedReply() {
  const reply = {} as {
    resolve: (seed: string) => void;
    reject: (error: Error) => void;
  };
  vi.mocked(getSeedPhrase).mockImplementationOnce(
    () =>
      new Promise((resolve, reject) => {
        reply.resolve = resolve;
        reply.reject = reject;
      }),
  );
  return reply;
}

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(getSeedPhrase)
    .mockReset()
    .mockImplementation(async () => SEED);
  copyToClipboard.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const store = configureStore({
  reducer: { rpc: rpcReducer, wallet: walletSlice.reducer },
});
const view = (fingerprint: string, shown = true) => {
  store.dispatch(
    walletReady({
      fingerprint,
      address: "tb1q",
      network: "testnet",
      peer_id: "p",
    }),
  );
  return (
    <Provider store={store}>
      <SnackbarProvider>
        {shown ? <WalletRecoveryView /> : <span>another page</span>}
      </SnackbarProvider>
    </Provider>
  );
};
const done = () =>
  [...container.querySelectorAll("a")].find(
    (element) => element.textContent === "Done",
  );
const hide = () =>
  container.querySelector<HTMLButtonElement>(
    '[data-testid="wallet-recovery-hide"]',
  );
const reveal = () =>
  container.querySelector<HTMLButtonElement>(
    '[data-testid="wallet-recovery-reveal"]',
  );

it("asks the engine for the seed of the shown wallet once, when the user reveals it", async () => {
  await act(async () => root.render(view("wallet-a")));
  expect(getSeedPhrase).not.toHaveBeenCalled();
  expect(wordsInPage()).toBe(false);

  await act(async () => reveal()!.click());

  expect(getSeedPhrase).toHaveBeenCalledOnce();
  expect(getSeedPhrase).toHaveBeenCalledWith("wallet-a");
  expect(
    container.querySelector('[data-testid="seed-words"]')?.textContent,
  ).toContain("about");
  expect(reveal()).toBeNull();
});

it("drops the words when another wallet opens", async () => {
  await act(async () => root.render(view("wallet-a")));
  await act(async () => reveal()!.click());
  expect(container.textContent).toContain("about");

  await act(async () => root.render(view("wallet-b")));

  expect(container.textContent).not.toContain("about");
  expect(reveal()).not.toBeNull();
});

it("shows the error when the engine refuses the seed", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(getSeedPhrase).mockRejectedValueOnce(
    new Error("The wallet wallet-a is not the open wallet"),
  );
  await act(async () => root.render(view("wallet-a")));

  await act(async () => reveal()!.click());

  expect(document.body.textContent).toContain(
    "The wallet wallet-a is not the open wallet",
  );
  expect(container.querySelector('[data-testid="seed-words"]')).toBeNull();
  expect(reveal()).not.toBeNull();
});

it("shows no words that arrive after another wallet replaced the view", async () => {
  let reply!: (seed: string) => void;
  vi.mocked(getSeedPhrase).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        reply = resolve;
      }),
  );
  await act(async () => root.render(view("wallet-a")));
  await act(async () => reveal()!.click());
  await act(async () => root.render(view("wallet-b")));

  await act(async () => reply(SEED));

  expect(document.body.textContent).not.toContain("about");
  expect(reveal()).not.toBeNull();
});

it("keeps the words off the page until the reveal, with the warning and Done", async () => {
  await act(async () => root.render(view("wallet-a")));
  expect(container.textContent).toContain(
    "Make sure that nobody can see your screen.",
  );
  expect(container.textContent).toContain(
    "Anyone who has these words can take your coins. Never type them into a website.",
  );
  expect(container.querySelector('[data-testid="seed-words"]')).toBeNull();
  expect(hide()).toBeNull();
  expect(done()?.getAttribute("aria-disabled")).toBeNull();
  expect(done()?.getAttribute("href")).toBe("#wallet");
});

it("shows the words as numbered tiles that can be copied", async () => {
  await act(async () => root.render(view("wallet-a")));
  await act(async () => reveal()!.click());

  const tiles = [
    ...container.querySelectorAll('[data-testid="seed-words"] li'),
  ];
  expect(tiles).toHaveLength(12);
  expect(tiles[0].textContent).toBe("1abandon");
  expect(tiles[11].textContent).toBe("12about");
  expect(
    container.querySelector('[data-testid="seed-copy"]')?.textContent,
  ).toBe("Copy words");
});

it("holds the place of the words with as many hidden tiles before the reveal", async () => {
  await act(async () => root.render(view("wallet-a")));
  const placeholder = container.querySelector(
    '[data-testid="seed-placeholder"]',
  );
  expect(placeholder?.getAttribute("aria-hidden")).toBe("true");
  expect(placeholder?.querySelectorAll("li")).toHaveLength(12);
  expect(placeholder?.textContent).not.toMatch(/[a-z]/);

  await act(async () => reveal()!.click());
  expect(
    container.querySelectorAll('[data-testid="seed-words"] li'),
  ).toHaveLength(12);
  expect(
    container.querySelector('[data-testid="seed-placeholder"]'),
  ).toBeNull();
  const card = container.querySelector('[data-testid="wallet-recovery-card"]');
  expect(card?.querySelectorAll("ol")).toHaveLength(1);

  await act(async () => hide()!.click());
  expect(
    container.querySelectorAll('[data-testid="seed-placeholder"] li'),
  ).toHaveLength(12);
});

it("drops the words on Hide, so the next reveal asks the engine again", async () => {
  await act(async () => root.render(view("wallet-a")));
  await act(async () => reveal()!.click());
  expect(hide()?.textContent).toBe("Hide words");

  await act(async () => hide()!.click());
  expect(wordsInPage()).toBe(false);
  expect(hide()).toBeNull();

  await act(async () => reveal()!.click());
  expect(getSeedPhrase).toHaveBeenCalledTimes(2);
  expect(container.textContent).toContain("about");
});

it("drops the words when the page is left", async () => {
  await act(async () => root.render(view("wallet-a")));
  await act(async () => reveal()!.click());
  await act(async () => root.render(<span>another page</span>));

  await act(async () => root.render(view("wallet-a")));
  expect(container.textContent).not.toContain("about");
  expect(reveal()).not.toBeNull();
});

it("says that the wallet is not ready and disables Done without a wallet", async () => {
  const noWallet = configureStore({
    reducer: { rpc: rpcReducer, wallet: walletSlice.reducer },
  });
  await act(async () =>
    root.render(
      <Provider store={noWallet}>
        <SnackbarProvider>
          <WalletRecoveryView />
        </SnackbarProvider>
      </Provider>,
    ),
  );
  expect(container.textContent).toContain("wallet not ready");
  expect(reveal()).toBeNull();
  expect(done()?.getAttribute("aria-disabled")).toBe("true");
});

it("asks the engine once for a double click on Reveal, and Hide drops the words", async () => {
  const first = nextSeedReply();
  await act(async () => root.render(view("wallet-a")));
  await act(async () => {
    reveal()!.click();
    reveal()!.click();
  });
  await act(async () => first.resolve(SEED));
  expect(getSeedPhrase).toHaveBeenCalledOnce();
  expect(wordsInPage()).toBe(true);
  await act(async () => hide()!.click());

  expect(wordsInPage()).toBe(false);
  expect(reveal()).not.toBeNull();
});

it.each([
  ["the page is left", (): React.ReactNode => view("wallet-a", false)],
  ["another wallet opens", (): React.ReactNode => view("wallet-b")],
])("reports nothing of a reveal that fails after %s", async (_, next) => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const reply = nextSeedReply();
  await act(async () => root.render(view("wallet-a")));
  await act(async () => reveal()!.click());
  await act(async () => root.render(next()));

  await act(async () => reply.reject(new Error("The engine refused")));

  expect(document.body.textContent).not.toContain("The engine refused");
  expect(errors).not.toHaveBeenCalled();
});

it("shows no words that arrive after the page is left", async () => {
  const reply = nextSeedReply();
  await act(async () => root.render(view("wallet-a")));
  await act(async () => reveal()!.click());
  await act(async () => root.render(view("wallet-a", false)));

  await act(async () => reply.resolve(SEED));
  await act(async () => root.render(view("wallet-a")));

  expect(wordsInPage()).toBe(false);
  expect(reveal()).not.toBeNull();
});

it("gives the words to the clipboard only", async () => {
  const logs = (["log", "info", "warn", "error", "debug"] as const).map(
    (level) => vi.spyOn(console, level),
  );
  await act(async () => root.render(view("wallet-a")));
  await act(async () => reveal()!.click());
  expect(copyToClipboard).not.toHaveBeenCalled();

  await act(async () =>
    container.querySelector<HTMLElement>('[data-testid="seed-copy"]')!.click(),
  );

  expect(copyToClipboard).toHaveBeenCalledOnce();
  expect(copyToClipboard).toHaveBeenCalledWith(SEED);
  const page = document.body.cloneNode(true) as HTMLElement;
  page.querySelector('[data-testid="seed-words"]')!.replaceChildren();
  expect(SEED.split(" ").some((word) => page.innerHTML.includes(word))).toBe(
    false,
  );
  for (const log of logs) expect(log).not.toHaveBeenCalled();
});

it("keeps the focus on the control that takes the place of Reveal and Hide", async () => {
  const reply = nextSeedReply();
  await act(async () => root.render(view("wallet-a")));
  await act(async () => reveal()!.focus());
  await act(async () => reveal()!.click());
  expect(document.activeElement).toBe(reveal());
  expect(container.querySelector('[role="status"]')?.textContent).toBe(
    "Reading the seed phrase",
  );

  await act(async () => reply.resolve(SEED));
  expect(document.activeElement).toBe(hide());

  await act(async () => hide()!.click());
  expect(document.activeElement).toBe(reveal());
});

it("shows the warning as a note, which is not announced on each visit", async () => {
  await act(async () => root.render(view("wallet-a")));
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.querySelector('[role="note"]')?.textContent).toContain(
    "Anyone who has these words can take your coins.",
  );
});
