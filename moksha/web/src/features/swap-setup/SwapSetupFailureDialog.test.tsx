// @vitest-environment jsdom
import { SwapSetupErrorKind } from "gui-shared/models";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import SwapSetupFailureDialog from "./SwapSetupFailureDialog";
import {
  parseSwapSetupErrorKind,
  SWAP_SETUP_ERROR_COPY,
} from "@/protocol/swapSetupErrors";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(async () => {
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.innerHTML = "";
});

async function show(element: React.ReactElement) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(element));
  return root;
}

it("has its own title for every kind and never says that no Bitcoin was locked", () => {
  const titles = Object.values(SwapSetupErrorKind).map(
    (kind) => SWAP_SETUP_ERROR_COPY[kind].title,
  );
  expect(new Set(titles).size).toBe(titles.length);
  expect(JSON.stringify(SWAP_SETUP_ERROR_COPY)).not.toMatch(
    /no bitcoin was locked/i,
  );
});

it("accepts only a kind on the closed list from across the boundary", () => {
  expect(parseSwapSetupErrorKind("CaptchaFailed")).toBe(
    SwapSetupErrorKind.CaptchaFailed,
  );
  for (const value of ["tb1qrefund is not valid", "constructor", 7])
    expect(parseSwapSetupErrorKind(value)).toBe(SwapSetupErrorKind.Other);
  for (const value of [null, undefined])
    expect(parseSwapSetupErrorKind(value)).toBeNull();
});

it("says the same on a website, and only the extension shows the engine's text", async () => {
  const kind = SwapSetupErrorKind.InsufficientBitcoin;
  const details = "The wallet can spend 0.001 BTC, not 0.002 BTC";
  const onDone = vi.fn();
  const onAction = vi.fn();
  const root = await show(
    <SwapSetupFailureDialog
      error={{ kind, details: null }}
      onDone={onDone}
      onAction={onAction}
    />,
  );
  const website = document.body.textContent;
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>(
        '[data-testid="swap-setup-failure-action"]',
      )
      ?.click(),
  );
  expect(onDone).toHaveBeenCalledOnce();
  expect(onAction).toHaveBeenCalledWith("amount");
  await act(async () => root.unmount());

  await show(
    <SwapSetupFailureDialog error={{ kind, details }} onDone={() => {}} />,
  );
  const { title, body } = SWAP_SETUP_ERROR_COPY[kind];
  expect(website).toBe(`${title}${body}CloseChange amount`);
  expect(document.body.textContent).toBe(
    `${title}${body}Details${details}Done`,
  );
});
