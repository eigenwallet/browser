import { Alert, AlertTitle, Box, Button } from "@mui/material";
import { useAppDispatch } from "gui-shared/store";
import { useBrowserSelector } from "@/state/store";
import {
  releaseNoticeClosed,
  selectOpenRelease,
} from "@/state/releaseSlice";

export default function ReleaseNotice() {
  const version = useBrowserSelector(selectOpenRelease);
  const dispatch = useAppDispatch();
  const websiteUrl = import.meta.env.VITE_WEBSITE_URL;
  if (version === null || typeof websiteUrl !== "string") return null;
  return (
    <Alert
      severity="info"
      role="status"
      onClose={() => dispatch(releaseNoticeClosed(version))}
      closeText="Close"
      data-testid="release-notice"
      sx={{ flex: "none" }}
      slotProps={{
        message: {
          sx: {
            flex: 1,
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            columnGap: 2,
            rowGap: 1,
          },
        },
      }}
    >
      <Box>
        <AlertTitle>Eigenwallet {version} is available</AlertTitle>
        Version {import.meta.env.VITE_MOKSHA_VERSION} is installed.
      </Box>
      {import.meta.env.VITE_EXTENSION_BROWSER !== "chrome" && (
        <Button
          component="a"
          href={websiteUrl}
          target="_blank"
          rel="noopener"
          variant="outlined"
          color="inherit"
          size="small"
          data-testid="release-notice-link"
          sx={{ flex: "none", ml: "auto" }}
        >
          Get the update
        </Button>
      )}
    </Alert>
  );
}
