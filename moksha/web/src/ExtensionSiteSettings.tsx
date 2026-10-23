import { Box, Typography } from "@mui/material";
import { useAppDispatch } from "gui-shared/store";
import ConnectedSites from "./ConnectedSites";
import { setPreferredSwapSite } from "./browserTakerSlice";
import { usePreferredSwapSite } from "./useExtensionSite";
import SectionHeading from "./SectionHeading";

export default function ExtensionSiteSettings() {
  const dispatch = useAppDispatch();
  const origin = usePreferredSwapSite();
  return (
    <Box sx={{ display: "grid", gap: 2 }}>
      <SectionHeading>Swap sites</SectionHeading>
      <Typography color="text.secondary">
        Choose the site to open for new swaps and manage site access.
      </Typography>
      <ConnectedSites
        defaultOrigin={origin}
        onDefault={(site) => dispatch(setPreferredSwapSite(site))}
      />
    </Box>
  );
}
