import { Box, Typography } from "@mui/material";
import { useAppDispatch } from "gui-shared/store";
import ConnectedSites from "./ConnectedSites";
import { setPreferredSwapSite } from "@/state/browserSettingsSlice";
import { usePreferredSwapSite } from "./useExtensionSite";
import SectionHeading from "@/shared/ui/SectionHeading";

export default function ExtensionSiteSettings() {
  const dispatch = useAppDispatch();
  const origin = usePreferredSwapSite();
  return (
    <Box sx={{ display: "grid", gap: 2 }}>
      <SectionHeading>Default sites</SectionHeading>
      <Typography color="text.secondary">
        Pick the default site for new swaps and manage site access.
      </Typography>
      <ConnectedSites
        defaultOrigin={origin}
        onDefault={(site) => dispatch(setPreferredSwapSite(site))}
      />
    </Box>
  );
}
