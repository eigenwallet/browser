import {
  Box,
  Button,
  Divider,
  FormControlLabel,
  Link,
  Radio,
  RadioGroup,
  Tooltip,
  Typography,
} from "@mui/material";
import {
  AccountBalanceWalletOutlined,
  AddCircleOutline,
  FolderOpenOutlined,
  KeyOutlined,
  LockOpenOutlined,
  UploadFileOutlined,
} from "@mui/icons-material";
import { useEffect, useRef, type ReactNode } from "react";
import { revealOnTab } from "@/shared/lib/revealOnTab";
import { WalletSetupRoute } from "gui-shared/models";
import { extensionDocsUrl } from "@/shared/lib/docs";
import SegmentedStepper, { type WizardStep } from "@/shared/ui/SegmentedStepper";

export const ROUTES: Record<
  WalletSetupRoute,
  { title: string; step: WizardStep; action: string; testId: string }
> = {
  [WalletSetupRoute.New]: {
    title: "Create a new wallet",
    step: { label: "Back up phrase", Icon: AddCircleOutline },
    action: "Create wallet",
    testId: "setup-new-seed",
  },
  [WalletSetupRoute.Existing]: {
    title: "Restore from seed phrase",
    step: { label: "Enter phrase", Icon: KeyOutlined },
    action: "Restore wallet",
    testId: "setup-existing-seed",
  },
  [WalletSetupRoute.Open]: {
    title: "Open a saved wallet",
    step: { label: "Select wallet", Icon: FolderOpenOutlined },
    action: "Open wallet",
    testId: "setup-open-wallet",
  },
  [WalletSetupRoute.Backup]: {
    title: "Restore from backup file",
    step: { label: "Choose file", Icon: UploadFileOutlined },
    action: "Restore wallet",
    testId: "setup-restore-backup",
  },
};

export const ROUTE_ORDER = [
  WalletSetupRoute.New,
  WalletSetupRoute.Existing,
  WalletSetupRoute.Open,
  WalletSetupRoute.Backup,
];

function wizardSteps(route: WalletSetupRoute | null): WizardStep[] {
  return [
    { label: "Choose", Icon: AccountBalanceWalletOutlined },
    route == null
      ? { label: "Details", Icon: KeyOutlined }
      : ROUTES[route].step,
    { label: "Open", Icon: LockOpenOutlined },
  ];
}

export const LIST_SX = {
  pl: 2.5,
  m: 0,
  display: "grid",
  gap: 0.75,
  color: "text.secondary",
} as const;

export function StepHeading({ children }: { children: ReactNode }) {
  return (
    <Typography component="h2" id="wallet-setup-title" variant="h6">
      {children}
    </Typography>
  );
}

export function OptionList({
  name,
  value,
  onChange,
  testId,
  children,
}: {
  name: string;
  value: string;
  onChange: (value: string) => void;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <RadioGroup
      aria-labelledby="wallet-setup-title"
      name={name}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      data-testid={testId}
      sx={{ borderTop: 1, borderColor: "divider" }}
    >
      {children}
    </RadioGroup>
  );
}

export function OptionRow({
  value,
  testId,
  disabled,
  media,
  title,
  detail,
}: {
  value: string;
  testId: string;
  disabled: boolean;
  media: ReactNode;
  title: string;
  detail: ReactNode;
}) {
  return (
    <FormControlLabel
      value={value}
      disabled={disabled}
      data-testid={testId}
      labelPlacement="start"
      control={
        <Radio
          sx={{
            color: "text.secondary",
            "&.Mui-checked": { color: "text.primary" },
          }}
        />
      }
      label={
        <Box
          sx={{ display: "flex", alignItems: "center", gap: 1.75, minWidth: 0 }}
        >
          <Box
            sx={{
              width: 40,
              height: 40,
              flexShrink: 0,
              display: "grid",
              placeItems: "center",
              borderRadius: "50%",
              bgcolor: "action.hover",
            }}
          >
            {media}
          </Box>
          <Box sx={{ minWidth: 0 }}>
            <Typography fontWeight={500} sx={{ overflowWrap: "anywhere" }}>
              {title}
            </Typography>
            <Typography
              variant="body2"
              color="text.secondary"
              sx={{ fontSize: 13 }}
            >
              {detail}
            </Typography>
          </Box>
        </Box>
      }
      sx={{
        m: 0,
        py: 0.75,
        pl: 0.5,
        justifyContent: "space-between",
        gap: 1,
        borderBottom: 1,
        borderColor: "divider",
        "& .MuiFormControlLabel-label": { flex: 1, minWidth: 0 },
        "&:hover": { bgcolor: disabled ? undefined : "action.hover" },
        "&:has(input:focus-visible)": {
          outline: "3px solid",
          outlineColor: "text.primary",
          outlineOffset: 2,
        },
      }}
    />
  );
}

export function WizardFrame({
  screenTestId,
  step,
  route,
  help = true,
  error = null,
  errorTestId = "setup-submit-error",
  onBack,
  backTestId = "setup-route-back",
  main = null,
  children,
}: {
  screenTestId: string;
  step: number;
  route: WalletSetupRoute | null;
  help?: boolean;
  error?: string | null;
  errorTestId?: string;
  onBack?: () => void;
  backTestId?: string;
  main?: ReactNode;
  children: ReactNode;
}) {
  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const section = mainRef.current;
    if (!section) return;
    section.focus({ preventScroll: true });
    const { top, bottom } = section.getBoundingClientRect();
    if (top < 0 || bottom > window.innerHeight) {
      section.scrollIntoView({ block: "start" });
    }
  }, []);

  const px = { xs: 2.5, sm: 3.5 };
  return (
    <Box
      data-testid={screenTestId}
      sx={{
        flex: "1 1 auto",
        minHeight: 0,
        display: "flex",
        flexDirection: "column",
      }}
    >
      <Box sx={{ flexShrink: 0, px, py: 1.5 }}>
        <SegmentedStepper steps={wizardSteps(route)} step={step} />
      </Box>
      <Divider />
      <Box
        component="section"
        ref={mainRef}
        tabIndex={-1}
        aria-labelledby="wallet-setup-title"
        sx={{
          flex: "1 1 auto",
          minHeight: 0,
          overflowY: "auto",
          px,
          py: 1.5,
          display: "flex",
          flexDirection: "column",
          gap: 1.5,
          outline: "none",
        }}
      >
        {children}
        {help && (
          <Typography
            variant="body2"
            color="text.secondary"
            sx={{ mt: "auto", pt: 0.5, fontSize: 13 }}
          >
            Need help?{" "}
            <Link
              href={extensionDocsUrl("wallet")}
              target="_blank"
              rel="noopener"
              color="inherit"
            >
              See the wallet guide
            </Link>
          </Typography>
        )}
      </Box>
      <Divider />
      <Box
        component="footer"
        onKeyUp={revealOnTab}
        sx={{
          flexShrink: 0,
          px,
          py: 1,
          display: "flex",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 1,
          "& > button.Mui-focusVisible": {
            outline: "3px solid",
            outlineColor: "text.primary",
            outlineOffset: 2,
          },
        }}
      >
        <Button
          data-testid={onBack ? backTestId : undefined}
          onClick={onBack}
          disabled={onBack == null}
          sx={{ visibility: onBack ? "visible" : "hidden" }}
        >
          Back
        </Button>
        <Box sx={{ flex: 1 }} />
        <Tooltip
          open={error != null}
          title={
            error != null && (
              <span role="alert" data-testid={errorTestId}>
                {error}
              </span>
            )
          }
          placement="top-end"
          arrow
          disableHoverListener
          disableFocusListener
          disableTouchListener
          slotProps={{
            popper: { disablePortal: true },
            tooltip: {
              sx: {
                bgcolor: "error.main",
                color: "error.contrastText",
                fontSize: 13,
                lineHeight: "18px",
                maxWidth: 320,
                overflowWrap: "anywhere",
              },
            },
            arrow: { sx: { color: "error.main" } },
          }}
        >
          <Box component="span" sx={{ display: "inline-flex" }}>
            {main}
          </Box>
        </Tooltip>
      </Box>
    </Box>
  );
}
