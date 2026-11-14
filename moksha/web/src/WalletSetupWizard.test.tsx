// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { WalletSetupRoute, type WalletSetupRequest } from "gui-shared/models";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  RestoreBackup,
  shouldRetainExistingSeedDraft,
  WalletSetupStep,
} from "./WalletSetupWizard";

vi.mock("./engine", () => ({ resolveSetup: vi.fn() }));
vi.mock("./store", () => ({ useBrowserSelector: vi.fn() }));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const tooltipOn = (buttonTestId: string, errorTestId: string) => {
  const button = container.querySelector<HTMLButtonElement>(
    `[data-testid=${buttonTestId}]`,
  )!;
  const tooltip = document.querySelector<HTMLElement>("[role=tooltip]");
  return {
    button,
    error: tooltip?.querySelector(`[role=alert][data-testid=${errorTestId}]`),
  };
};

it("shows a rejected phrase as a tooltip on Restore wallet until the phrase changes", async () => {
  const onSeedChange = vi.fn();
  await act(async () =>
    root.render(
      <WalletSetupStep
        request={{
          request_id: "restore-phrase",
          answered: false,
          step: {
            type: "SeedDetails",
            content: {
              route: WalletSetupRoute.Existing,
              wallets: [],
              error: {
                type: "InvalidSeedPhrase",
                content: {
                  message: "Word 7 is not in the BIP39 English word list",
                },
              },
            },
          },
        }}
        existingSeedDraft="one two three four five six orbitt eight nine ten eleven twelve"
        onExistingSeedDraftChange={onSeedChange}
      />,
    ),
  );

  const { button, error } = tooltipOn(
    "setup-choose-continue",
    "setup-engine-error",
  );
  expect(error?.textContent).toBe(
    "Word 7 is not in the BIP39 English word list",
  );
  expect(button.disabled).toBe(true);

  const input = container.querySelector<HTMLTextAreaElement>(
    "[data-testid=setup-seed-input]",
  )!;
  const setValue = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value",
  )!.set!;
  await act(async () => {
    setValue.call(input, "one two");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(onSeedChange).toHaveBeenCalledWith("one two");
  expect(document.querySelector("[data-testid=setup-engine-error]")).toBeNull();
});

const renderRestoreBackup = (
  pending: boolean,
  submitError: string | null = null,
) =>
  act(async () =>
    root.render(
      <RestoreBackup
        pending={pending}
        submitError={submitError}
        onAnswer={vi.fn()}
      />,
    ),
  );
const byTestId = <T extends HTMLElement>(testId: string) =>
  container.querySelector<T>(`[data-testid=${testId}]`)!;

it("keeps restore unavailable until a ZIP is selected", async () => {
  await renderRestoreBackup(false);
  const restore = byTestId<HTMLButtonElement>("setup-backup-restore");
  expect(restore.disabled).toBe(true);

  const input = byTestId<HTMLInputElement>("setup-backup-file");
  Object.defineProperty(input, "files", {
    value: [new File([], "eigenwallet.zip")],
  });
  await act(async () =>
    input.dispatchEvent(new Event("change", { bubbles: true })),
  );
  expect(restore.disabled).toBe(false);
  expect(byTestId("setup-backup-picker").textContent).toContain(
    "eigenwallet.zip",
  );
});

it("disables the entire ZIP picker while restoring", async () => {
  await renderRestoreBackup(true);
  for (const testId of [
    "setup-backup-picker",
    "setup-backup-file",
    "setup-backup-restore",
  ])
    expect(
      byTestId<HTMLButtonElement | HTMLInputElement>(testId).disabled,
    ).toBe(true);
});

it("shows a submission error as a tooltip on Restore wallet", async () => {
  await renderRestoreBackup(false, "Cannot read the file");
  const { error } = tooltipOn("setup-backup-restore", "setup-submit-error");
  expect(error?.textContent).toBe("Cannot read the file");
});

it.each([
  { firstWalletSetup: true, hidden: null, confirmationDisabled: false },
  { firstWalletSetup: false, hidden: "true", confirmationDisabled: true },
])(
  "shows the phrase and enables confirmation only for the first wallet: $firstWalletSetup",
  async ({ firstWalletSetup, hidden, confirmationDisabled }) => {
    await act(async () =>
      root.render(
        <WalletSetupStep
          request={{
            request_id: "direct-backup",
            answered: false,
            step: {
              type: "BackupSeed",
              content: {
                seed: "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
                first_wallet_setup: firstWalletSetup,
              },
            },
          }}
          existingSeedDraft=""
          onExistingSeedDraftChange={vi.fn()}
        />,
      ),
    );

    const words = byTestId("seed-words");
    expect(words.getAttribute("aria-hidden")).toBe(hidden);
    expect(words.textContent?.includes("abandon")).toBe(firstWalletSetup);
    expect(words.textContent?.includes("about")).toBe(firstWalletSetup);
    expect(container.querySelector('[data-testid="seed-reveal"]') != null).toBe(
      !firstWalletSetup,
    );
    const confirmation = container.querySelector<HTMLInputElement>(
      'input[type="checkbox"]',
    )!;
    expect(confirmation.disabled).toBe(confirmationDisabled);
    expect(byTestId<HTMLButtonElement>("setup-backup-continue").disabled).toBe(
      true,
    );
  },
);

it("keeps the imported phrase mounted across validation requests", () => {
  const request = {
    request_id: "seed-request-1",
    answered: false,
    step: {
      type: "SeedDetails",
      content: {
        route: WalletSetupRoute.Existing,
        wallets: [],
      },
    },
  } satisfies WalletSetupRequest;
  const invalidRequest = {
    ...request,
    request_id: "seed-request-2",
    step: {
      ...request.step,
      content: {
        ...request.step.content,
        error: {
          type: "InvalidSeedPhrase" as const,
          content: { message: "invalid checksum" },
        },
      },
    },
  } satisfies WalletSetupRequest;

  expect(shouldRetainExistingSeedDraft(request, false)).toBe(true);
  expect(shouldRetainExistingSeedDraft(invalidRequest, false)).toBe(true);
  expect(shouldRetainExistingSeedDraft(null, true)).toBe(true);
  expect(
    shouldRetainExistingSeedDraft(
      {
        request_id: "choice-request",
        answered: false,
        step: { type: "ChooseSeed", content: { wallets: [] } },
      },
      false,
    ),
  ).toBe(false);
  expect(shouldRetainExistingSeedDraft(null, false)).toBe(false);
});
