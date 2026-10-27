// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { WalletSetupRoute } from "gui-shared/models";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RestoreBackup, WalletSetupStep } from "./WalletSetupWizard";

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
  const button = container.querySelector<HTMLButtonElement>(`[data-testid=${buttonTestId}]`)!;
  const tooltip = document.querySelector<HTMLElement>("[role=tooltip]");
  return { button, tooltip, error: tooltip?.querySelector(`[role=alert][data-testid=${errorTestId}]`) };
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
                content: { message: "Word 7 is not in the BIP39 English word list" },
              },
            },
          },
        }}
        existingSeedDraft="one two three four five six orbitt eight nine ten eleven twelve"
        onExistingSeedDraftChange={onSeedChange}
      />,
    ),
  );

  const { button, tooltip, error } = tooltipOn("setup-choose-continue", "setup-engine-error");
  expect(error?.textContent).toBe("Word 7 is not in the BIP39 English word list");
  expect(tooltip?.querySelector(".MuiTooltip-arrow")).not.toBeNull();
  expect(button.disabled).toBe(true);

  const input = container.querySelector<HTMLTextAreaElement>("[data-testid=setup-seed-input]")!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  await act(async () => {
    setValue.call(input, "one two");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(onSeedChange).toHaveBeenCalledWith("one two");
  expect(document.querySelector("[data-testid=setup-engine-error]")).toBeNull();
});

it("shows a submission error as a tooltip on Restore wallet", async () => {
  await act(async () =>
    root.render(<RestoreBackup pending={false} submitError="Cannot read the file" onAnswer={vi.fn()} />),
  );

  const { error } = tooltipOn("setup-backup-restore", "setup-submit-error");
  expect(error?.textContent).toBe("Cannot read the file");
});
