import { Alert, AlertTitle, Box, ButtonBase } from "@mui/material";
import ExpandMoreRounded from "@mui/icons-material/ExpandMoreRounded";
import { useId, useState } from "react";
import { useAppDispatch } from "gui-shared/store";
import { useBrowserSelector } from "@/state/store";
import { PROMPT_WINDOW } from "@/extension/prompt/promptWindow";
import {
  devAlertClosed,
  devAlertKey,
  selectOpenDevAlerts,
  type DevAlert,
} from "@/state/devAlertsSlice";

export default function DevAlerts() {
  const open = useBrowserSelector(selectOpenDevAlerts);
  const alerts = PROMPT_WINDOW
    ? open.filter((alert) => alert.show_in_popup)
    : open;
  const dispatch = useAppDispatch();
  return (
    <DevAlertsView
      alerts={alerts}
      onClose={(key) => dispatch(devAlertClosed(key))}
    />
  );
}

const RANK = { error: 0, warning: 1, info: 2 } as const;

const SHORT_BODY_LENGTH = 160;
const SHORT_BODY_LINES = 3;

function DevAlertsView({
  alerts,
  onClose,
}: {
  alerts: DevAlert[];
  onClose: (key: string) => void;
}) {
  if (alerts.length === 0) return null;
  const sorted = [...alerts].sort(
    (left, right) => RANK[left.severity] - RANK[right.severity],
  );
  return (
    <Box
      data-testid="dev-alerts"
      sx={{
        flex: "none",
        display: "grid",
        gap: 1.5,
        overflowWrap: "anywhere",
      }}
    >
      {sorted.map((alert) => {
        const key = devAlertKey(alert);
        return (
          <DevAlertCard key={key} alert={alert} onClose={() => onClose(key)} />
        );
      })}
    </Box>
  );
}

function DevAlertCard({
  alert,
  onClose,
}: {
  alert: DevAlert;
  onClose: () => void;
}) {
  const long =
    alert.body.length > SHORT_BODY_LENGTH ||
    alert.body.split("\n").length > SHORT_BODY_LINES;
  const [expanded, setExpanded] = useState(false);
  const bodyId = useId();
  const body = (
    <Box id={bodyId} sx={{ whiteSpace: "pre-line" }}>
      {alert.body}
    </Box>
  );
  return (
    <Alert
      severity={alert.severity}
      role={alert.severity === "info" ? "status" : "alert"}
      onClose={onClose}
      closeText="Close"
      data-testid={`dev-alert-${alert.id}`}
    >
      <AlertTitle>{alert.title}</AlertTitle>
      {long ? (
        <>
          <ButtonBase
            data-testid={`dev-alert-${alert.id}-toggle`}
            aria-expanded={expanded}
            aria-controls={expanded ? bodyId : undefined}
            onClick={() => setExpanded(!expanded)}
            sx={{
              typography: "body2",
              fontWeight: 500,
              borderRadius: 1,
              mb: expanded ? 0.5 : 0,
            }}
          >
            {expanded ? "Hide details" : "Show details"}
            <ExpandMoreRounded
              fontSize="small"
              sx={{ transform: expanded ? "rotate(180deg)" : undefined }}
            />
          </ButtonBase>
          {expanded && body}
        </>
      ) : (
        body
      )}
    </Alert>
  );
}
