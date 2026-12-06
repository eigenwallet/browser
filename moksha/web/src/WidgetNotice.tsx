import { Box, Button, Paper, Typography } from "@mui/material";
import { OpenInNew } from "@mui/icons-material";
import type { ReactNode } from "react";
import { openWallet } from "@/widgetTransport";

export default function WidgetNotice({
  title,
  children,
  action = true,
}: {
  title: string;
  children: ReactNode;
  action?: boolean;
}) {
  return (
    <Paper
      variant="outlined"
      data-testid="widget-notice"
      sx={{ p: 3, display: "grid", gap: 2, justifyItems: "start" }}
    >
      <Typography component="h2" variant="h6">
        {title}
      </Typography>
      <Box sx={{ color: "text.secondary" }}>{children}</Box>
      {action && (
        <Button
          variant="contained"
          endIcon={<OpenInNew />}
          data-testid="widget-open-wallet"
          onClick={openWallet}
        >
          Open Eigenwallet
        </Button>
      )}
    </Paper>
  );
}
