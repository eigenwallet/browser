import { useAppDispatch } from "gui-shared/store";
import ConnectedSites from "./ConnectedSites";
import { setPreferredSwapSite } from "@/state/browserSettingsSlice";
import { usePreferredSwapSite } from "./extensionSite";
import { SettingsList } from "@/features/settings/SettingRow";

export default function ExtensionSiteSettings() {
  const dispatch = useAppDispatch();
  const origin = usePreferredSwapSite();
  return (
    <SettingsList>
      <ConnectedSites
        defaultOrigin={origin}
        onDefault={(site) => dispatch(setPreferredSwapSite(site))}
      />
    </SettingsList>
  );
}
