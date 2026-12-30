// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { WalletSetupRoute, type WalletSetupRequest } from "gui-shared/models";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import WalletSetupWizard, {
  shouldRetainExistingSeedDraft,
  WalletSetupStep,
} from "./WalletSetupWizard";
import { RestoreBackup } from "./walletWizardRestoreViews";
import { WalletSetupProgress } from "./walletWizardProgressViews";
import {
  getSetupSeed,
  resolveSetup,
  restoreWalletBackup,
} from "@/engine-client/engine";
import { useBrowserSelector } from "@/state/store";
import { selectWalletSetupWait } from "@/state/walletSlice";

const SEED =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

vi.mock("@/engine-client/engine", () => ({
  resolveSetup: vi.fn(),
  restoreWalletBackup: vi.fn(),
  getSetupSeed: vi.fn(async () => SEED),
}));
vi.mock("@/state/store", () => ({ useBrowserSelector: vi.fn() }));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(getSetupSeed)
    .mockReset()
    .mockImplementation(async () => SEED);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.mocked(useBrowserSelector).mockReset();
  container.remove();
  vi.unstubAllGlobals();
});

it.each([
  ["preparing", "Details"],
  ["generating", "Back up phrase"],
])("keeps the wizard visible while %s the next step", async (wait, label) => {
  vi.mocked(useBrowserSelector).mockImplementation((selector) =>
    selector === selectWalletSetupWait ? wait : null,
  );
  await act(async () =>
    root.render(<WalletSetupWizard shown idle="Retry wallet setup" />),
  );
  expect(byTestId("setup-screen-preparing").textContent).toContain(label);
  expect(container.textContent).not.toContain("Retry wallet setup");
  expect(
    container.querySelector("[data-testid=setup-screen-progress]"),
  ).toBeNull();
});

const backupStep = (requestId: string, firstWalletSetup: boolean) => (
  <WalletSetupStep
    request={{
      request_id: requestId,
      answered: false,
      step: {
        type: "BackupSeed",
        content: { first_wallet_setup: firstWalletSetup },
      },
    }}
    existingSeedDraft=""
    onExistingSeedDraftChange={vi.fn()}
  />
);

const tooltipOn = (buttonTestId: string, errorTestId: string) => {
  const button = container.querySelector<HTMLButtonElement>(
    `[data-testid=${buttonTestId}]`,
  )!;
  const tooltip = container.querySelector<HTMLElement>("[role=tooltip]");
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
        onRestore={vi.fn()}
        onAnswer={vi.fn()}
      />,
    ),
  );
const byTestId = <T extends HTMLElement>(testId: string) =>
  container.querySelector<T>(`[data-testid=${testId}]`)!;

it("keeps the browser from checking or completing the seed phrase", async () => {
  await act(async () =>
    root.render(
      <WalletSetupStep
        request={{
          request_id: "restore-phrase",
          answered: false,
          step: {
            type: "SeedDetails",
            content: { route: WalletSetupRoute.Existing, wallets: [] },
          },
        }}
        existingSeedDraft=""
        onExistingSeedDraftChange={vi.fn()}
      />,
    ),
  );

  const input = container.querySelector<HTMLTextAreaElement>(
    "[data-testid=setup-seed-input]",
  )!;
  expect(input.getAttribute("spellcheck")).toBe("false");
  expect(input.getAttribute("autocomplete")).toBe("off");
  expect(input.getAttribute("autocorrect")).toBe("off");
  expect(input.getAttribute("autocapitalize")).toBe("off");
});

it("reveals the setup footer on Tab without moving it on focus", async () => {
  await renderRestoreBackup(false);
  const back = byTestId<HTMLButtonElement>("setup-route-back");
  const footer = back.closest("footer")!;
  footer.scrollIntoView = vi.fn();

  await act(async () => back.focus());
  expect(document.activeElement).toBe(back);
  expect(footer.scrollIntoView).not.toHaveBeenCalled();
  back.dispatchEvent(new KeyboardEvent("keyup", { key: "Tab", bubbles: true }));
  expect(footer.scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
});

it("brings the entire file picker into view on Tab", async () => {
  await renderRestoreBackup(false);
  const picker = byTestId<HTMLButtonElement>("setup-backup-picker");
  picker.scrollIntoView = vi.fn();
  picker.dispatchEvent(
    new KeyboardEvent("keyup", { key: "Tab", bubbles: true }),
  );
  expect(picker.scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
});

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
      root.render(backupStep("direct-backup", firstWalletSetup)),
    );

    expect(getSetupSeed).toHaveBeenCalledWith("direct-backup");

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

it("shows an error and allows no confirmation when the engine refuses the setup seed", async () => {
  vi.mocked(getSetupSeed).mockRejectedValueOnce(
    new Error("No wallet-setup step is pending under gone"),
  );
  await act(async () => root.render(backupStep("gone", true)));

  expect(container.querySelector('[data-testid="seed-words"]')).toBeNull();
  const confirmation = container.querySelector<HTMLInputElement>(
    'input[type="checkbox"]',
  )!;
  expect(confirmation.disabled).toBe(true);
  const { error } = tooltipOn("setup-backup-continue", "setup-submit-error");
  expect(error?.textContent).toBe("No wallet-setup step is pending under gone");
});

it("shows only the words of the setup step on screen, also when an older reply arrives late", async () => {
  const replies = new Map<string, (seed: string) => void>();
  vi.mocked(getSetupSeed).mockImplementation(
    (requestId) =>
      new Promise((resolve) => {
        replies.set(requestId, resolve);
      }),
  );
  await act(async () => root.render(backupStep("first", true)));
  await act(async () => root.render(backupStep("second", true)));

  await act(async () => replies.get("second")!("omega omega omega"));
  await act(async () => replies.get("first")!("alpha alpha alpha"));

  expect(byTestId("seed-words").textContent).toContain("omega");
  expect(container.textContent).not.toContain("alpha");
});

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

it("disables the step while an answer runs, and shows its error until the next answer", async () => {
  const replies: { resolve: () => void; reject: (error: Error) => void }[] =
    [];
  vi.mocked(resolveSetup).mockImplementation(
    () =>
      new Promise<void>((resolve, reject) => replies.push({ resolve, reject })),
  );
  await act(async () =>
    root.render(
      <WalletSetupStep
        request={{
          request_id: "choose",
          answered: false,
          step: { type: "ChooseSeed", content: { wallets: [] } },
        }}
        existingSeedDraft=""
        onExistingSeedDraftChange={vi.fn()}
      />,
    ),
  );
  const answer = () =>
    act(async () => tooltipOn("setup-route-continue", "x").button.click());

  await answer();
  expect(resolveSetup).toHaveBeenLastCalledWith("choose", {
    type: "Route",
    content: WalletSetupRoute.New,
  });
  expect(tooltipOn("setup-route-continue", "x").button.disabled).toBe(true);
  await act(async () => replies[0].reject(new Error("The engine stopped")));
  const failed = tooltipOn("setup-route-continue", "setup-submit-error");
  expect(failed.button.disabled).toBe(false);
  expect(failed.error?.textContent).toBe("The engine stopped");

  await answer();
  expect(tooltipOn("setup-route-continue", "x").button.disabled).toBe(true);
  expect(
    document.querySelector("[data-testid=setup-submit-error]"),
  ).toBeNull();
  await act(async () => replies[1].resolve());
  expect(tooltipOn("setup-route-continue", "x").button.disabled).toBe(false);
  expect(
    document.querySelector("[data-testid=setup-submit-error]"),
  ).toBeNull();
});

const details = (route: WalletSetupRoute): WalletSetupRequest["step"] => ({
  type: "SeedDetails",
  content: { route, wallets: [] },
});

it("sends the selected ZIP again after a rejected setup answer", async () => {
  const send = vi.mocked(restoreWalletBackup).mockReset();
  send.mockRejectedValueOnce(new Error("Send failed")).mockResolvedValueOnce();
  await act(async () =>
    root.render(
      <WalletSetupStep
        request={{
          request_id: "restore",
          answered: false,
          step: details(WalletSetupRoute.Backup),
        }}
        existingSeedDraft=""
        onExistingSeedDraftChange={vi.fn()}
      />,
    ),
  );
  const input = byTestId<HTMLInputElement>("setup-backup-file");
  const file = new File([], "backup.zip");
  Object.defineProperty(input, "files", { value: [file] });
  await act(async () =>
    input.dispatchEvent(new Event("change", { bubbles: true })),
  );
  const restore = byTestId<HTMLButtonElement>("setup-backup-restore");
  await act(async () => restore.click());
  expect(byTestId("setup-submit-error").textContent).toBe("Send failed");
  await act(async () => restore.click());
  expect(send.mock.calls).toEqual([
    ["restore", file],
    ["restore", file],
  ]);
  expect(container.querySelector("[data-testid=setup-submit-error]")).toBeNull();
});

it.each<[string, WalletSetupRequest["step"], string[]]>([
  [
    "choices",
    { type: "ChooseSeed", content: { wallets: [] } },
    ["setup-route-continue"],
  ],
  [
    "open",
    details(WalletSetupRoute.Open),
    ["setup-route-back", "setup-choose-continue"],
  ],
  [
    "existing",
    details(WalletSetupRoute.Existing),
    ["setup-route-back", "setup-choose-continue"],
  ],
  [
    "backup",
    details(WalletSetupRoute.Backup),
    ["setup-route-back", "setup-backup-restore"],
  ],
  [
    "backup",
    { type: "BackupSeed", content: { first_wallet_setup: true } },
    ["setup-backup-import", "setup-backup-continue"],
  ],
  ["preparing", { type: "Introduction" }, []],
])(
  "keeps the buttons of the %s screen in its footer, under the step",
  async (screen, step, buttons) => {
    await act(async () =>
      root.render(
        <WalletSetupStep
          request={{ request_id: "step", answered: false, step }}
          existingSeedDraft=""
          onExistingSeedDraftChange={vi.fn()}
        />,
      ),
    );
    const frame = byTestId(`setup-screen-${screen}`);
    const [bar, body, footer] = [...frame.children].filter(
      (part) => part.tagName !== "HR",
    );
    expect([bar.tagName, body.tagName, footer.tagName]).toEqual([
      "DIV",
      "SECTION",
      "FOOTER",
    ]);
    expect(getComputedStyle(body).overflowY).toBe("auto");
    expect(buttons.filter((id) => !footer.contains(byTestId(id)))).toEqual([]);
  },
);

it("keeps the button of the wait for the wallet in its footer", async () => {
  await act(async () =>
    root.render(<WalletSetupProgress route={WalletSetupRoute.Open} />),
  );
  const footer = byTestId("setup-screen-progress").querySelector("footer");
  expect(footer?.textContent).toContain("Opening…");
});
