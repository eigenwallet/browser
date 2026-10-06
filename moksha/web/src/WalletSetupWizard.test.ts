import { WalletSetupRoute, type WalletSetupRequest } from "gui-shared/models";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  BackupSeedPage,
  seedDetailsNavigation,
  SeedDetailsActions,
  shouldRetainExistingSeedDraft,
  walletSourceDescription,
  WalletSetupStep,
  RestoreBackup,
} from "./WalletSetupWizard";
import { backupResponse, buildChoice } from "./walletSetupAnswers";

vi.mock("./engine", () => ({ resolveSetup: vi.fn() }));
vi.mock("./store", () => ({ useBrowserSelector: vi.fn() }));

describe("wallet setup answers", () => {
  it("offers a fourth backup route", () => {
    const markup = renderToStaticMarkup(
      createElement(WalletSetupStep, {
        request: {
          request_id: "choose-wallet",
          answered: false,
          step: { type: "ChooseSeed", content: { wallets: [] } },
        },
        existingSeedDraft: "",
        choosingWallet: true,
        onExistingSeedDraftChange: vi.fn(),
        onChooseWallet: vi.fn(),
      }),
    );
    expect(markup).toContain("Restore from backup");
    expect(markup).toContain('data-testid="setup-restore-backup"');
  });

  it("keeps restore unavailable until a ZIP is selected", () => {
    const markup = renderToStaticMarkup(
      createElement(RestoreBackup, {
        pending: false,
        submitError: null,
        onAnswer: vi.fn(),
      }),
    );
    expect(markup).toContain("Choose ZIP file");
    expect(markup).toContain("No file selected");
    expect(markup).toContain("text-transform:none");
    expect(markup).toContain(
      "Restore the full profile including swap data from your eigenwallet.zip backup.",
    );
    expect(markup).not.toContain("its history will be merged");
    expect(markup).toMatch(
      /<button[^>]*MuiButton-fullWidth[^>]*data-testid="setup-backup-picker"[^>]*>[\s\S]*Choose ZIP file[\s\S]*No file selected[\s\S]*?<\/button>/,
    );
    expect(markup).toMatch(
      /<button[^>]*disabled=""[^>]*data-testid="setup-backup-restore"/,
    );
  });

  it("disables the entire ZIP picker while restoring", () => {
    const markup = renderToStaticMarkup(
      createElement(RestoreBackup, {
        pending: true,
        submitError: null,
        onAnswer: vi.fn(),
      }),
    );
    expect(markup).toMatch(
      /<button[^>]*disabled=""[^>]*data-testid="setup-backup-picker"/,
    );
    expect(markup).toMatch(
      /<input[^>]*disabled=""[^>]*data-testid="setup-backup-file"/,
    );
  });

  it("shows file-read and submission errors in the restore screen", () => {
    const markup = renderToStaticMarkup(
      createElement(RestoreBackup, {
        pending: false,
        submitError: "Cannot read the file",
        onAnswer: vi.fn(),
      }),
    );
    expect(markup).toContain("Cannot read the file");
    expect(markup).toContain('role="alert"');
  });

  it.each([true, false])(
    "renders a direct backup request with first_wallet_setup=%s without a prior chooser",
    (firstWalletSetup) => {
      const markup = renderToStaticMarkup(
        createElement(WalletSetupStep, {
          request: {
            request_id: "direct-backup",
            answered: false,
            step: {
              type: "BackupSeed",
              content: {
                seed: "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
                first_wallet_setup: firstWalletSetup,
              },
            },
          },
          existingSeedDraft: "",
          choosingWallet: false,
          onExistingSeedDraftChange: vi.fn(),
          onChooseWallet: vi.fn(),
        }),
      );

      expect(
        markup.includes("Without them, you cannot access unused deposits"),
      ).toBe(firstWalletSetup);
      expect(markup.includes("MuiAlert-standardWarning")).toBe(true);
      expect(markup.includes("Reveal the seed phrase")).toBe(!firstWalletSetup);
      expect(markup.includes("Never share them")).toBe(true);
    },
  );

  it("describes only wallet sources that are available", () => {
    expect(walletSourceDescription(false)).toBe(
      "Create a fresh wallet or restore one from its recovery phrase.",
    );
    expect(walletSourceDescription(true)).toContain(
      "Choose a saved wallet from this browser",
    );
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

  it("constructs only the answer allowed by the engine-selected route", () => {
    expect(buildChoice(WalletSetupRoute.Open, null, "")).toBeNull();
    expect(buildChoice(WalletSetupRoute.Open, "wallet-id", "")).toEqual({
      type: "Choice",
      content: { type: "StoredSeed", content: { id: "wallet-id" } },
    });
    expect(buildChoice(WalletSetupRoute.New, null, "")).toEqual({
      type: "Choice",
      content: { type: "NewSeed" },
    });
    expect(buildChoice(WalletSetupRoute.Existing, null, "   ")).toBeNull();
    expect(buildChoice(WalletSetupRoute.Backup, null, "one two")).toBeNull();
    expect(
      buildChoice(WalletSetupRoute.Existing, null, "  ONE   two "),
    ).toEqual({
      type: "Choice",
      content: {
        type: "ExistingSeed",
        content: { seed: ["one", "two"] },
      },
    });
  });

  it("answers both backup transitions explicitly", () => {
    expect(backupResponse(true)).toEqual({
      type: "BackupConfirmed",
      content: true,
    });
    expect(backupResponse(false)).toEqual({
      type: "BackupConfirmed",
      content: false,
    });
  });

  it("shows only the first-wallet backup controls and information", () => {
    const markup = renderToStaticMarkup(
      createElement(BackupSeedPage, {
        seed: "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
        firstWalletSetup: true,
        confirmed: false,
        pending: false,
        submitError: null,
        onConfirmedChange: vi.fn(),
        onImport: vi.fn(),
        onContinue: vi.fn(),
      }),
    );

    expect(markup).toContain("Save your seed phrase");
    expect(markup).toContain("I have written down my seed phrase");
    expect(markup).not.toContain("Reveal the seed phrase");
    expect(markup).toContain(
      "Without them, you cannot access unused deposits.",
    );
    expect(markup).not.toContain("Never share it with anyone");
    expect(markup).not.toContain('data-testid="setup-progress"');
    expect(markup).not.toContain("Secure your recovery phrase");
    expect(markup).not.toContain("the only way to recover this wallet");
    expect(markup).not.toContain('data-testid="setup-backup-back"');
    expect(markup).toContain('data-testid="setup-backup-import"');
    expect(markup).toContain('data-testid="setup-backup-continue"');
    expect(markup).toContain("disabled");
  });

  it("offers a restart instead of Back on the saved-wallet chooser", async () => {
    const onAnswer = vi.fn(async () => {});
    const actions = createElement(SeedDetailsActions, {
      route: WalletSetupRoute.Open,
      choice: buildChoice(WalletSetupRoute.Open, "wallet-id", ""),
      pending: false,
      onAnswer,
    });
    const markup = renderToStaticMarkup(actions);

    expect(markup).toContain('data-testid="setup-create-or-import"');
    expect(markup).toContain("Import or create instead");
    expect(markup).not.toContain('data-testid="setup-route-back"');

    await seedDetailsNavigation(WalletSetupRoute.Open, onAnswer).onClick();

    expect(onAnswer).toHaveBeenCalledWith({ type: "Restart" });
  });

  it("keeps Back on create and import details", async () => {
    for (const route of [WalletSetupRoute.New, WalletSetupRoute.Existing]) {
      const onAnswer = vi.fn(async () => {});
      const markup = renderToStaticMarkup(
        createElement(SeedDetailsActions, {
          route,
          choice: buildChoice(route, null, "seed"),
          pending: false,
          onAnswer,
        }),
      );

      expect(markup).toContain('data-testid="setup-route-back"');
      expect(markup).not.toContain('data-testid="setup-create-or-import"');
      await seedDetailsNavigation(route, onAnswer).onClick();
      expect(onAnswer).toHaveBeenCalledWith({ type: "Back" });
    }
  });
});
