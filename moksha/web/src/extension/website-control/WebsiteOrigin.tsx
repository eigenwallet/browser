import { Box, Typography } from "@mui/material";
import { alpha } from "@mui/material/styles";
import standardOrigins from "../../../firefox/default-origins.json";

export default function WebsiteOrigin({
  origin,
  testId,
}: {
  origin: string;
  testId: string;
}) {
  if (standardOrigins.includes(origin)) return null;
  return (
    <Box
      data-testid={testId}
      sx={{
        flex: "none",
        display: "flex",
        justifyContent: "space-between",
        gap: 1.25,
        px: 1.5,
        py: 0.875,
        borderRadius: 2.5,
        bgcolor: (theme) => alpha(theme.palette.primary.main, 0.14),
      }}
    >
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{ flex: "none" }}
      >
        Initiated on
      </Typography>
      <Typography
        variant="caption"
        sx={{
          minWidth: 0,
          textAlign: "right",
          fontFamily: "monospace",
          fontWeight: 500,
          overflowWrap: "anywhere",
        }}
      >
        {origin}
      </Typography>
    </Box>
  );
}
