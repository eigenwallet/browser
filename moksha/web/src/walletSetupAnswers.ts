import { WalletSetupRoute, type WalletSetupResponse } from "gui-shared/models";

export function buildChoice(
  route: WalletSetupRoute,
  selected: string | null,
  seed: string,
): WalletSetupResponse | null {
  if (route === WalletSetupRoute.Open) {
    if (selected == null) {
      return null;
    }
    return {
      type: "Choice",
      content: { type: "StoredSeed", content: { id: selected } },
    };
  }
  if (route === WalletSetupRoute.New) {
    return { type: "Choice", content: { type: "NewSeed" } };
  }
  if (route !== WalletSetupRoute.Existing || seed.trim() === "") {
    return null;
  }
  return {
    type: "Choice",
    content: {
      type: "ExistingSeed",
      content: { seed: seed.trim().toLowerCase().split(/\s+/) },
    },
  };
}

export function backupResponse(confirmed: boolean): WalletSetupResponse {
  return { type: "BackupConfirmed", content: confirmed };
}
