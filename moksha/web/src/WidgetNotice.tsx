import { Button } from "@mui/material";
import type { ReactNode } from "react";
import { openWallet } from "@/widgetTransport";
import { WidgetCard } from "@/WidgetCard";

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
    <WidgetCard
      testId="widget-notice"
      title={title}
      actions={
        action && (
          <Button
            variant="contained"
            data-testid="widget-open-wallet"
            onClick={openWallet}
          >
            Open Eigenwallet
          </Button>
        )
      }
    >
      {children}
    </WidgetCard>
  );
}
