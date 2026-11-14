import { WalletSetupRoute } from "gui-shared/models";
import { expect, it } from "vitest";
import { buildChoice } from "./walletSetupAnswers";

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
