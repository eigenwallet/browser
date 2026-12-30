import SwapStepFrame, { SwapStepBox } from "@/features/swap/SwapStepFrame";
import WebsiteOrigin from "./WebsiteOrigin";
import type { WebsiteStartRequest } from "@/protocol/websiteRequests";
import { selectWebsiteStart } from "@/state/websitesSlice";
import useAddressValidation from "@/features/swap-setup/useAddressValidation";
import useFocusedApproval, { approvalIsFocused } from "@/shared/lib/useFocusedApproval";
import CheckCircleRounded from "@mui/icons-material/CheckCircleRounded";
import CloseIcon from "@mui/icons-material/Close";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import InfoOutlinedIcon from "@mui/icons-material/InfoOutlined";
import SyncIcon from "@mui/icons-material/Sync";
import QrCode2Icon from "@mui/icons-material/QrCode2";
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  FormControlLabel,
  IconButton,
  Radio,
  RadioGroup,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useSnackbar } from "notistack";
import {
  ClickToCopy,
  BitcoinIcon,
  GroupedAddress,
  SatsAmount,
  MoneroIcon,
} from "gui-shared/components";
import { BitcoinLockEstimatePurpose } from "gui-shared/models";
import { useAppDispatch } from "gui-shared/store";
import {
  selectEndpoints,
  setMoneroAddress,
  setBitcoinRefundAddress,
} from "@/state/browserSettingsSlice";
import {
  selectAnySwapDriverLive,
  selectPreRunStartFlow,
} from "@/state/swapsSlice";
import {
  selectBitcoinLockEstimates,
  selectBitcoinLockEstimateStatus,
} from "@/state/bitcoinLockSlice";
import {
  backWebsiteStart,
  closeWebsiteStart,
  confirmWebsiteStart,
} from "@/engine-client/engine";
import { useBrowserSelector } from "@/state/store";
import { shallowEqual } from "react-redux";
import { EngineState } from "@/engine-client/useEngine";
import { useWalletAutoSync } from "@/features/wallet/useWalletAutoSync";
import {
  bitcoinDepositUri,
  formatSatsForBtcInput,
  websiteDepositSats,
  websiteQuote,
  websiteSwapFunded,
} from "@/features/swap-setup/swapAmount";
import {
  selectWalletSyncErrors,
  walletIsSyncing,
} from "@/features/wallet/walletOperationViews";
import {
  SYNC_FAILURE_NOTICE_MS,
  shortSyncError,
  useSyncFailureNotice,
} from "@/features/wallet/useSyncFailureNotice";
import { writeClipboard } from "@/shared/lib/clipboard";
import SwapStartChecklist from "@/features/swap-setup/SwapStartChecklist";
import QrCodeDialog from "@/shared/ui/QrCodeDialog";
import { Waiting } from "@/shared/ui/takerCommonViews";
import { selectBitcoinStatus } from "@/state/walletSlice";
import { BUILD_NETWORK } from "@/shared/lib/buildNetwork";

type DepositView = {
  depositSats: number;
  balanceSats: number;
  pendingSats: number;
  lockSats: number;
  feeSats: number;
  address: string;
  canContinue: boolean;
};

export function WebsiteStartPane({ engine }: { engine: EngineState }) {
  const request = useBrowserSelector(selectWebsiteStart);
  const setup = useBrowserSelector(
    (state) => selectPreRunStartFlow(state) !== null,
  );
  if (request === null) return null;
  switch (request.step) {
    case "details":
    case "checking":
      return (
        <WebsiteAddressesStep
          key={request.id}
          engine={engine}
          request={request}
        />
      );
    case "deposit":
      return (
        <OpenWebsiteDeposit
          key={request.id}
          engine={engine}
          request={request}
        />
      );
    case "starting":
      return setup ? null : <WebsiteStartWait />;
  }
}

function WebsiteAddressesStep({
  engine,
  request,
}: {
  engine: EngineState;
  request: WebsiteStartRequest;
}) {
  const dispatch = useAppDispatch();
  const { enqueueSnackbar } = useSnackbar();
  const { moneroAddress, bitcoinRefundAddress = "" } =
    useBrowserSelector(selectEndpoints);
  const monero = useAddressValidation(
    engine.run,
    "validate_monero_address",
    moneroAddress,
    BUILD_NETWORK,
  );
  const refund = useAddressValidation(
    engine.run,
    "validate_bitcoin_address",
    bitcoinRefundAddress,
    BUILD_NETWORK,
  );
  const [refundOpen, setRefundOpen] = useState(false);
  const refundToAddress = refundOpen || bitcoinRefundAddress.trim() !== "";
  const [refundChosen, setRefundChosen] = useState(false);
  const checking = request.step === "checking";
  const missing =
    monero.valid !== true
      ? "monero"
      : refundToAddress && refund.valid !== true
        ? "refund"
        : null;
  const validating = monero.pending || (refundToAddress && refund.pending);
  const [asked, setAsked] = useState<{
    field: "monero" | "refund";
    text: string;
  } | null>(null);
  const moneroInput = useRef<HTMLTextAreaElement>(null);
  const refundInput = useRef<HTMLTextAreaElement>(null);
  const continueButton = useRef<HTMLButtonElement>(null);
  const [wasMissing, setWasMissing] = useState(missing !== null);
  if (wasMissing !== (missing !== null)) setWasMissing(missing !== null);
  useEffect(() => {
    if (
      !wasMissing &&
      (moneroInput.current?.matches(":focus") ||
        refundInput.current?.matches(":focus"))
    ) {
      continueButton.current?.focus();
    }
  }, [wasMissing]);
  const chooseRefund = (destination: string) => {
    const toAddress = destination === "address";
    setRefundOpen(toAddress);
    setRefundChosen(toAddress);
    if (!toAddress) dispatch(setBitcoinRefundAddress(""));
  };
  const reviewed = useFocusedApproval(request.id);
  const close = () => {
    closeWebsiteStart(request.id).catch((error: unknown) => {
      console.error("Could not close the swap", error);
    });
  };
  const confirm = () => {
    if (checking || validating) return;
    if (missing === null) {
      if (!reviewed || !approvalIsFocused()) return;
      confirmWebsiteStart(request.id).catch((error: unknown) => {
        enqueueSnackbar(
          `Could not continue: ${error instanceof Error ? error.message : String(error)}`,
          { variant: "error" },
        );
      });
      return;
    }
    const entered =
      (missing === "monero" ? moneroAddress : bitcoinRefundAddress).trim() !==
      "";
    const coin = missing === "monero" ? "Monero" : "Bitcoin";
    setAsked({
      field: missing,
      text: entered ? `Check the ${coin} address` : `Enter a ${coin} address`,
    });
    (missing === "monero" ? moneroInput : refundInput).current?.focus();
  };
  const notice = (field: "monero" | "refund") =>
    asked?.field === field && missing === field ? asked : null;
  const continueOnEnter = (event: React.KeyboardEvent) => {
    if (event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    confirm();
  };

  return (
    <SwapStepFrame
      testId="swap-addresses-pane"
      step={1}
      title="Where should the XMR go?"
      onClose={close}
      logsSwapId={null}
      footer={
        <>
          <Button
            variant="outlined"
            color="inherit"
            data-testid="swap-addresses-cancel"
            onClick={close}
          >
            Cancel
          </Button>
          <Button
            variant="contained"
            ref={continueButton}
            data-testid="swap-addresses-continue"
            disabled={checking || validating || !reviewed}
            startIcon={
              checking ? (
                <CircularProgress size={18} color="inherit" />
              ) : undefined
            }
            onClick={confirm}
          >
            {checking ? "Checking the wallet" : "Continue"}
          </Button>
        </>
      }
    >
      <WebsiteOrigin origin={request.origin} testId="swap-addresses-origin" />
      <SwapStepBox action notice={notice("monero")}>
        <Typography variant="body2" fontWeight={700} sx={SWAP_ADDRESS_LABEL_SX}>
          <MoneroIcon sx={{ fontSize: 20, color: "primary.main" }} />
          Monero receive address
        </Typography>
        <TextField
          fullWidth
          hiddenLabel
          multiline
          minRows={2}
          autoFocus
          size="small"
          placeholder="Monero address"
          sx={SWAP_ADDRESS_FIELD_SX}
          value={moneroAddress}
          disabled={checking}
          error={monero.valid === false}
          helperText={monero.error}
          inputRef={moneroInput}
          onKeyDown={continueOnEnter}
          onChange={(event) => {
            setAsked(null);
            dispatch(setMoneroAddress(event.target.value));
          }}
          slotProps={{
            input: {
              endAdornment: monero.valid === true && (
                <CheckCircleRounded
                  data-testid="swap-addresses-monero-valid"
                  aria-label="Valid address"
                  sx={{ fontSize: 18, color: "success.main", ml: 0.5 }}
                />
              ),
            },
            htmlInput: {
              "aria-label": "Monero address",
              "data-testid": "swap-addresses-monero",
            },
          }}
        />
      </SwapStepBox>
      <SwapStepBox notice={notice("refund")}>
        <Typography
          id="swap-addresses-refund-label"
          variant="body2"
          fontWeight={700}
          sx={SWAP_ADDRESS_LABEL_SX}
        >
          <BitcoinIcon sx={{ fontSize: 20, color: "#f7931a" }} />
          Bitcoin refund address
        </Typography>
        <RadioGroup
          aria-labelledby="swap-addresses-refund-label"
          name="swap-addresses-refund-to"
          value={refundToAddress ? "address" : "wallet"}
          onChange={(event) => chooseRefund(event.target.value)}
        >
          <FormControlLabel
            value="wallet"
            disabled={checking}
            data-testid="swap-addresses-refund-to-wallet"
            control={<Radio size="small" />}
            label="Extension wallet"
          />
          <FormControlLabel
            value="address"
            disabled={checking}
            data-testid="swap-addresses-refund-to-address"
            control={<Radio size="small" />}
            label="Enter another address"
          />
        </RadioGroup>
        {refundToAddress && (
          <TextField
            fullWidth
            hiddenLabel
            multiline
            size="small"
            placeholder="Bitcoin address"
            sx={SWAP_ADDRESS_FIELD_SX}
            value={bitcoinRefundAddress}
            disabled={checking}
            error={refund.valid === false}
            helperText={refund.error}
            autoFocus={refundChosen}
            inputRef={refundInput}
            onKeyDown={continueOnEnter}
            onChange={(event) => {
              setAsked(null);
              setRefundOpen(true);
              dispatch(setBitcoinRefundAddress(event.target.value));
            }}
            slotProps={{
              htmlInput: {
                "aria-label": "Bitcoin refund address",
                "data-testid": "swap-addresses-refund",
              },
            }}
          />
        )}
      </SwapStepBox>
    </SwapStepFrame>
  );
}

const SWAP_ADDRESS_LABEL_SX = {
  display: "flex",
  alignItems: "center",
  gap: 1,
} as const;

const SWAP_ADDRESS_FIELD_SX = {
  "& .MuiInputBase-root": { py: 1 },
  "&& .MuiInputBase-input": {
    py: 0,
    fontFamily: "monospace",
    fontSize: "0.8125rem",
    lineHeight: 1.45,
  },
} as const;

function WebsiteStartWait() {
  return (
    <SwapStepFrame
      step={3}
      title="Negotiating the final offer"
      logsSwapId={null}
      footer={
        <>
          <Button variant="outlined" color="inherit" disabled>
            Cancel
          </Button>
          <Button variant="contained" disabled>
            Start swap
          </Button>
        </>
      }
    >
      <SwapStartChecklist progress={null} />
    </SwapStepFrame>
  );
}

function OpenWebsiteDeposit({
  engine,
  request,
}: {
  engine: EngineState;
  request: WebsiteStartRequest;
}) {
  const status = useBrowserSelector(selectBitcoinStatus);
  const { enteredSats } = request;
  const quote = useBrowserSelector(
    (state) => websiteQuote(state.maker.quotes[request.maker.peerId]),
  );
  const latest = useBrowserSelector(
    (state) =>
      selectBitcoinLockEstimates(state)[BitcoinLockEstimatePurpose.Entered],
  );
  const estimateStatus = useBrowserSelector((state) =>
    selectBitcoinLockEstimateStatus(state, BitcoinLockEstimatePurpose.Entered),
  );
  const swapRunning = useBrowserSelector(selectAnySwapDriverLive);
  useWalletAutoSync({ engine, depositOpen: true, swapRunning });

  const estimate =
    latest?.entered_sats === enteredSats && estimateStatus.type !== "failed"
      ? latest
      : null;

  const close = () => {
    closeWebsiteStart(request.id).catch((error: unknown) => {
      console.error("Could not close the deposit", error);
    });
  };
  const back = () => {
    backWebsiteStart(request.id).catch((error: unknown) => {
      console.error("Could not go back to the addresses", error);
    });
  };

  let deposit: DepositView | PendingDeposit;
  if (status == null || estimate === null || quote === undefined) {
    deposit = {
      waitingForMaker: quote === undefined,
      error: estimateStatus.type === "failed" ? estimateStatus.error : null,
    };
  } else {
    deposit = {
      depositSats: websiteDepositSats(estimate, status, quote),
      balanceSats: status.confirmed_sats + status.pending_sats,
      pendingSats: status.pending_sats,
      lockSats: estimate.lock_sats,
      feeSats: estimate.fee_sats,
      address: status.address,
      canContinue: websiteSwapFunded(estimate, status, quote),
    };
  }
  return (
    <SwapDepositPane
      engine={engine}
      origin={request.origin}
      onBack={back}
      onClose={close}
      deposit={deposit}
    />
  );
}

type PendingDeposit = {
  waitingForMaker: boolean;
  error: string | null;
};

export function SwapDepositPane({
  engine,
  origin,
  onBack,
  onClose,
  deposit,
}: {
  engine: EngineState;
  origin: string;
  onBack: () => void;
  onClose: () => void;
  deposit: DepositView | PendingDeposit;
}) {
  const [addressHintOpen, setAddressHintOpen] = useState(false);
  const [openUri, setOpenUri] = useState<string | null>(null);
  const qrButton = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && openUri === null) qrButton.current?.focus();
    wasOpen.current = openUri !== null;
  }, [openUri]);
  const qrSuspended = openUri !== null && "waitingForMaker" in deposit;
  useLayoutEffect(() => {
    if (!qrSuspended) return;
    const dismiss = () => setOpenUri(null);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismiss();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("focusin", dismiss);
    };
  }, [qrSuspended]);
  const syncing = walletIsSyncing(
    engine.walletOpen,
    engine.activeWalletOperation,
  );
  const { closeSnackbar, enqueueSnackbar } = useSnackbar();
  const [scanRequested, setScanRequested] = useState(false);
  const [scanHeld, setScanHeld] = useState(false);
  const syncErrors = useBrowserSelector(selectWalletSyncErrors, shallowEqual);
  const failureNotice = useSyncFailureNotice({
    failure: syncErrors.length > 0 ? syncErrors.join("\n") : null,
    syncing,
  });

  useEffect(() => {
    if (failureNotice == null) return;
    const { error } = failureNotice;
    const key = `deposit-sync-failure-${failureNotice.round}`;
    const copyAndClose = () => {
      closeSnackbar(key);
      writeClipboard(error).catch((reason: unknown) => {
        enqueueSnackbar(`Could not copy the error: ${String(reason)}`, {
          variant: "error",
        });
      });
    };
    enqueueSnackbar(
      <Box
        data-testid="swap-deposit-sync-failed"
        onClick={copyAndClose}
        sx={{ cursor: "pointer", pr: 3 }}
      >
        Could not scan for the deposit: {shortSyncError(error)}
      </Box>,
      {
        key,
        variant: "warning",
        autoHideDuration: SYNC_FAILURE_NOTICE_MS,
        anchorOrigin: { vertical: "bottom", horizontal: "center" },
        action: (
          <IconButton
            size="small"
            color="inherit"
            aria-label="Close"
            data-testid="swap-deposit-sync-failed-close"
            onClick={() => closeSnackbar(key)}
            sx={{ position: "absolute", top: 2, right: 2 }}
          >
            <CloseIcon fontSize="small" />
          </IconButton>
        ),
      },
    );
    return () => closeSnackbar(key);
  }, [closeSnackbar, enqueueSnackbar, failureNotice]);

  if (scanRequested && !scanHeld && !syncing) setScanRequested(false);
  const scan = async () => {
    setScanRequested(true);
    setScanHeld(true);
    const held = new Promise((resolve) => setTimeout(resolve, SCAN_MINIMUM_MS));
    try {
      if (!syncing) await engine.run({ cmd: "sync_wallet" });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes("wallet operation is already running")) {
        enqueueSnackbar(`Could not scan for the deposit: ${message}`, {
          variant: "error",
        });
      }
    }
    await held;
    setScanHeld(false);
  };

  const backButton = (
    <Button
      variant="outlined"
      color="inherit"
      data-testid="swap-deposit-back"
      onClick={onBack}
    >
      Back
    </Button>
  );

  if ("waitingForMaker" in deposit) {
    if (addressHintOpen) setAddressHintOpen(false);
    if (deposit.error !== null && openUri !== null) setOpenUri(null);
    return (
      <SwapStepFrame
        testId="swap-deposit-pane"
        step={2}
        title="Checking the deposit"
        status={deposit.waitingForMaker ? "Waiting for maker" : "Estimating fee"}
        onStep={onBack}
        onClose={onClose}
        logsSwapId={null}
        footer={backButton}
      >
        {deposit.error !== null ? (
          <Alert severity="error" data-testid="swap-deposit-estimate-failed">
            Could not estimate the network fee: {deposit.error}
          </Alert>
        ) : deposit.waitingForMaker ? (
          <Waiting label="Waiting for a new quote from the maker" />
        ) : (
          <Waiting label="Estimating the network fee" />
        )}
      </SwapStepFrame>
    );
  }

  const uri = bitcoinDepositUri(deposit.address, deposit.depositSats);
  if (openUri !== null && openUri !== uri) setOpenUri(null);

  return (
    <SwapStepFrame
      testId="swap-deposit-pane"
      step={2}
      title="Send the deposit now"
      status={scanRequested ? "Scanning" : "Waiting for deposit"}
      statusTone={scanRequested ? "live" : "neutral"}
      onStep={onBack}
      onClose={onClose}
      logsSwapId={null}
      footer={
        <>
          {backButton}
          <Button
            variant="contained"
            data-testid="swap-deposit-sent"
            disabled={scanRequested || deposit.canContinue}
            startIcon={
              scanRequested ? (
                <CircularProgress size={18} color="inherit" />
              ) : undefined
            }
            onClick={() => void scan()}
          >
            {scanRequested ? "Scanning for deposit" : "I sent the funds"}
          </Button>
        </>
      }
    >
      <WebsiteOrigin origin={origin} testId="swap-deposit-origin" />
      <SwapStepBox>
        <Box
          data-testid="swap-deposit-summary"
          sx={{ display: "flex", flexDirection: "column", gap: 0.5 }}
        >
          <DepositRow
            label="Current balance"
            testId="swap-deposit-balance"
            action={
              <IconButton
                size="small"
                aria-label="Scan for the deposit"
                data-testid="swap-deposit-sync"
                disabled={syncing || scanRequested}
                onClick={() => void scan()}
              >
                <SyncIcon fontSize="small" />
              </IconButton>
            }
          >
            <SatsAmount amount={deposit.balanceSats} />
          </DepositRow>
          <DepositRow label="Pending" testId="swap-deposit-pending">
            <SatsAmount amount={deposit.pendingSats} />
          </DepositRow>
          <DepositRow label="Swap" testId="swap-deposit-lock">
            <SatsAmount amount={deposit.lockSats + deposit.feeSats} />
          </DepositRow>
          <DepositRow
            label="Including network fee"
            testId="swap-deposit-fee"
            labelIndent
            color="text.secondary"
          >
            <SatsAmount amount={deposit.feeSats} />
          </DepositRow>
          <Box sx={{ mt: 0.5, pt: 1, borderTop: 1, borderColor: "divider" }}>
            <DepositRow
              label="Still missing"
              testId="swap-deposit-missing"
              strong
            >
              <ClickToCopy content={formatSatsForBtcInput(deposit.depositSats)}>
                <SatsAmount amount={deposit.depositSats} />
              </ClickToCopy>
            </DepositRow>
          </Box>
        </Box>
      </SwapStepBox>
      <SwapStepBox action>
        <Tooltip
          title={DEPOSIT_ADDRESS_HINT}
          open={addressHintOpen}
          onOpen={() => setAddressHintOpen(true)}
          onClose={() => setAddressHintOpen(false)}
          describeChild
        >
          <Button
            variant="text"
            color="inherit"
            onClick={() => setAddressHintOpen(true)}
            endIcon={<InfoOutlinedIcon sx={{ fontSize: 18 }} />}
            sx={{
              alignSelf: "flex-start",
              minWidth: 0,
              p: 0,
              fontSize: (theme) => theme.typography.body1.fontSize,
              fontWeight: 700,
              "&:hover": { bgcolor: "transparent" },
            }}
          >
            Deposit address
          </Button>
        </Tooltip>
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 1.25,
            minWidth: 0,
          }}
        >
          <Box sx={{ flex: "1 1 12rem", minWidth: 0 }}>
            <ClickToCopy content={deposit.address}>
              <Typography
                variant="body2"
                data-testid="swap-deposit-address"
                sx={{
                  minWidth: 0,
                  fontFamily: "monospace",
                  overflowWrap: "anywhere",
                }}
              >
                <GroupedAddress address={deposit.address} />
              </Typography>
            </ClickToCopy>
          </Box>
          <DepositCopyButton content={deposit.address} />
        </Box>
        <Box sx={{ my: 0.5, borderTop: 1, borderColor: "divider" }} />
        <Typography variant="body1" fontWeight={700}>
          Please deposit exactly
        </Typography>
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 1.25,
          }}
        >
          <Typography
            component="div"
            variant="h5"
            fontWeight={700}
            color="primary.main"
            data-testid="swap-deposit-amount"
            sx={{ letterSpacing: "-0.02em" }}
          >
            <ClickToCopy content={formatSatsForBtcInput(deposit.depositSats)}>
              <SatsAmount amount={deposit.depositSats} />
            </ClickToCopy>
          </Typography>
          <DepositCopyButton
            content={formatSatsForBtcInput(deposit.depositSats)}
          />
        </Box>
        <Button
          color="inherit"
          fullWidth
          startIcon={<QrCode2Icon />}
          ref={qrButton}
          onClick={() => setOpenUri(uri)}
          data-testid="swap-deposit-qr-open"
          sx={{ bgcolor: "action.selected", textTransform: "none" }}
        >
          Show QR code
        </Button>
        <QrCodeDialog
          key={uri}
          open={openUri === uri}
          onClose={() => setOpenUri(null)}
          title="Scan to deposit"
          value={uri}
          label="Deposit QR code"
          testId="swap-deposit-qr"
          fullWidth
        />
      </SwapStepBox>
    </SwapStepFrame>
  );
}

const SCAN_MINIMUM_MS = 1_500;

const DEPOSIT_ADDRESS_HINT =
  "This is an address of the internal Bitcoin wallet running inside this browser. Deposit Bitcoin here to fund a swap";

function DepositCopyButton({ content }: { content: string }) {
  return (
    <ClickToCopy content={content}>
      <Button
        size="small"
        color="inherit"
        startIcon={<ContentCopyIcon sx={{ fontSize: 16 }} />}
        sx={{ flex: "none", bgcolor: "action.selected", textTransform: "none" }}
      >
        Copy
      </Button>
    </ClickToCopy>
  );
}

function DepositRow({
  label,
  testId,
  color = "text.primary",
  labelIndent = false,
  strong = false,
  action,
  children,
}: {
  label: string;
  testId: string;
  color?: string;
  labelIndent?: boolean;
  strong?: boolean;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <Box
      sx={{
        display: "flex",
        alignItems: "baseline",
        justifyContent: "space-between",
        flexWrap: "wrap",
        columnGap: 2,
      }}
    >
      <Typography
        variant="body2"
        color={strong ? "text.primary" : "text.secondary"}
        fontWeight={strong ? 500 : 400}
        sx={{ pl: labelIndent ? 2 : 0 }}
      >
        {label}
      </Typography>
      <Box
        sx={{
          minWidth: { xs: 0, sm: "12rem" },
          ml: "auto",
          display: "flex",
          alignItems: "center",
          justifyContent: "flex-end",
          gap: 0.5,
        }}
      >
        {action}
        <Typography
          component="div"
          variant="body1"
          fontWeight={strong ? 700 : 400}
          color={color}
          data-testid={testId}
          sx={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}
        >
          {children}
        </Typography>
      </Box>
    </Box>
  );
}
