import type { WebsiteStartCommand } from "@/state/extensionProtocol";
import useAddressValidation, {
  type AddressValidation,
} from "./useAddressValidation";
import { swapSetupModel, type SwapSetupModel } from "./swapSetupModel";
import AccountBalanceWalletOutlinedIcon from "@mui/icons-material/AccountBalanceWalletOutlined";
import ArrowDownwardIcon from "@mui/icons-material/ArrowDownward";
import ArrowForwardIcon from "@mui/icons-material/ArrowForward";
import ArrowUpwardIcon from "@mui/icons-material/ArrowUpward";
import InfoOutlinedIcon from "@mui/icons-material/InfoOutlined";
import {
  Alert,
  alpha,
  Box,
  Button,
  CircularProgress,
  Paper,
  Popover,
  Skeleton,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { useEffect, useId, useState } from "react";
import {
  BitcoinIcon,
  PiconeroAmount,
  SatsAmount,
  MoneroIcon,
} from "gui-shared/components";
import {
  BidQuote,
  type BitcoinLockAmountEstimate,
  type BitcoinLockAmountInput,
  BitcoinLockEstimatePurpose,
  Command,
} from "gui-shared/models";
import { useAppDispatch } from "gui-shared/store";
import {
  bitcoinQuickAmountSelected,
  selectBitcoinAmountInput,
  selectBitcoinLockEstimates,
  selectBitcoinLockEstimateStatus,
  selectBitcoinLockEstimateInputs,
  sameEstimateInput,
  selectSelectedBitcoinLockAmount,
  setBitcoinAmountInput,
} from "@/state/bitcoinLockSlice";
import { makerDialAddresses } from "@/state/makerSlice";
import {
  selectEndpoints,
  setMoneroAddress,
  setBitcoinRefundAddress,
} from "@/state/browserSettingsSlice";
import { selectAnySwapDriverLive } from "@/state/swapsSlice";
import {
  selectWebsiteStartHeld,
  swapStartErrorChanged,
  websiteStartHeld,
} from "@/state/swapCardsSlice";
import { requestBitcoinLockEstimate } from "@/engine-client/engine";
import {
  swapSetupErrorView,
  type SwapSetupErrorView,
} from "@/protocol/swapSetupErrors";
import ScrollingLine from "@/shared/ui/ScrollingLine";
import { VISUALLY_HIDDEN } from "@/shared/ui/visuallyHidden";
import { useBrowserSelector } from "@/state/store";
import { EngineState } from "@/engine-client/useEngine";
import { useWalletAutoSync } from "@/features/wallet/useWalletAutoSync";
import {
  amountEstimateIsValid,
  BITCOIN_DUST_SATS,
  lockWithinWalletBudget,
  formatSatsForBtcInput,
  minimumLockSats,
  roundPresetSats,
  walletMaximumEstimate,
  scheduleDefaultAmount,
} from "./swapAmount";
import ExpandableErrorDetails from "@/shared/ui/ExpandableErrorDetails";
import { endpointUrls } from "@/shared/lib/endpoints";
import { setupFormAnchor, type SetupFormTarget } from "./setupFormFocus";
import { isWidget } from "@/extension/platform/extensionRole";
import { openWallet } from "@/widgetTransport";
import { swapFlowActionSx } from "@/shared/ui/SwapFlowCard";
import { EngineButton } from "@/shared/ui/takerCommonViews";
import {
  selectSpendableBitcoin,
  type SpendableBitcoin,
} from "@/state/walletSlice";
import { INSET_FOCUS } from "@/shared/ui/lines";
import ReasonButton from "@/shared/ui/ReasonButton";
import { BUILD_NETWORK } from "@/shared/lib/buildNetwork";

const START_LABEL = isWidget ? "Continue in extension" : "Swap BTC for XMR";

function useSwapSetupModel(quote: BidQuote): SwapSetupModel {
  const walletStatus = useBrowserSelector(selectSpendableBitcoin);
  const bitcoinAmountInput = useBrowserSelector(selectBitcoinAmountInput);
  const selectedAmount = useBrowserSelector(selectSelectedBitcoinLockAmount);
  const estimates = useBrowserSelector(selectBitcoinLockEstimates);
  const enteredEstimateStatus = useBrowserSelector((state) =>
    selectBitcoinLockEstimateStatus(state, BitcoinLockEstimatePurpose.Entered),
  );
  const { moneroAddress } = useBrowserSelector(selectEndpoints);
  return swapSetupModel({
    quote,
    walletStatus,
    bitcoinAmountInput,
    selectedAmount,
    estimates,
    enteredEstimateStatus,
    moneroAddress,
    isWidget,
  });
}

function moneroAddressRefused(
  moneroAddress: string,
  validation: AddressValidation,
): boolean {
  return moneroAddress.trim() !== "" && validation.valid === false;
}

export function SwapSetupWidget({
  engine,
  quote,
}: {
  engine: EngineState;
  quote: BidQuote;
}) {
  const { moneroAddress, bitcoinRefundAddress = "" } =
    useBrowserSelector(selectEndpoints);
  const swapRunning = useBrowserSelector(selectAnySwapDriverLive);
  useWalletAutoSync({ engine, depositOpen: false, swapRunning });
  const [highlightMissing, setHighlightMissing] = useState(false);
  const moneroValidation = useAddressValidation(
    engine.run,
    "validate_monero_address",
    isWidget ? "" : moneroAddress,
    BUILD_NETWORK,
  );
  const refundValidation = useAddressValidation(
    engine.run,
    "validate_bitcoin_address",
    isWidget ? "" : bitcoinRefundAddress,
    BUILD_NETWORK,
  );

  return (
    <SwapSetupForm>
      <SwapSetupHeader />
      <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
        <AmountSection quote={quote} highlightMissing={highlightMissing} />
        {!isWidget && (
          <AddressSection
            highlightMissing={highlightMissing}
            moneroValidation={moneroValidation}
            refundValidation={refundValidation}
          />
        )}
      </Box>
      <SwapSetupNotes>
        <LockFee quote={quote} />
      </SwapSetupNotes>
      <StartButton
        engine={engine}
        quote={quote}
        moneroValidation={moneroValidation}
        refundValidation={refundValidation}
        onMissing={() => setHighlightMissing(true)}
      />
    </SwapSetupForm>
  );
}

const QUICK_AMOUNTS_SX = {
  display: "grid",
  containerType: "inline-size",
  gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
  gap: 0.75,
  minHeight: 30,
  "& > span": { display: "flex", gridColumn: 2, minWidth: 0 },
} as const;

const QUICK_AMOUNT_BUTTON_SX = {
  minHeight: 30,
  minWidth: 0,
  width: "100%",
  borderRadius: 999,
  px: 0.5,
  py: 0.25,
  fontSize: "0.75rem",
  lineHeight: 1.25,
  flexWrap: "wrap",
  columnGap: 0.5,
  overflowWrap: "anywhere",
  "@container (max-width: 340px)": {
    minHeight: 40,
    flexDirection: "column",
    flexWrap: "nowrap",
    fontSize: "0.6875rem",
    px: 0.25,
  },
} as const;

const QUICK_AMOUNT_IDLE_SX = {
  bgcolor: "background.default",
  color: "text.secondary",
} as const;

const REFUSAL_SETTLE_MS = 500;

export function SwapSetupSkeleton() {
  const held = useBrowserSelector(selectWebsiteStartHeld);

  return (
    <SwapSetupForm>
      <SwapSetupHeader />
      <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
        <AssetPanel>
          <AssetLabel>You pay</AssetLabel>
          <BitcoinAmountField value="0.00" error={false} />
          <Box sx={QUICK_AMOUNTS_SX} />
        </AssetPanel>
        <ReceivePanel piconero={null} />
        {!isWidget && (
          <AddressFields
            moneroAddress=""
            moneroError={false}
            refundAddress=""
            refundError={false}
          />
        )}
      </Box>
      <SwapSetupNotes>
        <LockFeeRow>
          <Skeleton width={72} />
        </LockFeeRow>
      </SwapSetupNotes>
      <StartArea>
        {held ? (
          <HeldStartButton />
        ) : (
          <Button variant="contained" fullWidth disabled>
            {START_LABEL}
          </Button>
        )}
      </StartArea>
    </SwapSetupForm>
  );
}

function AmountSection({
  quote,
  highlightMissing,
}: {
  quote: BidQuote;
  highlightMissing: boolean;
}) {
  const dispatch = useAppDispatch();
  const model = useSwapSetupModel(quote);
  const {
    enteredSats,
    amountEstimate,
    amountEstimateError,
    amountValidationError,
    amountIsValid,
    defaultEstimate,
    minEstimate,
    minimumSats,
  } = model;
  const walletStatus = useBrowserSelector(selectSpendableBitcoin);
  const bitcoinAmountInput = useBrowserSelector(selectBitcoinAmountInput);
  const selectedAmount = useBrowserSelector(selectSelectedBitcoinLockAmount);
  const estimateInputs = useBrowserSelector(selectBitcoinLockEstimateInputs);
  const [amountClearedAt, setAmountClearedAt] = useState<number | null>(null);

  useEffect(() => {
    if (walletStatus == null) {
      return;
    }

    const request = (
      purpose: BitcoinLockEstimatePurpose,
      input: BitcoinLockAmountInput,
    ) => {
      if (sameEstimateInput(estimateInputs[purpose], input)) return;
      requestBitcoinLockEstimate(purpose, input);
    };

    if (
      enteredSats != null &&
      enteredSats > BITCOIN_DUST_SATS &&
      selectedAmount?.entered_sats !== enteredSats
    ) {
      request(BitcoinLockEstimatePurpose.Entered, {
        type: "Entered",
        content: { entered_sats: enteredSats },
      });
    }
    request(BitcoinLockEstimatePurpose.Min, {
      type: "Locked",
      content: { lock_sats: minimumLockSats(quote) },
    });
    if (quote.max_quantity > BITCOIN_DUST_SATS) {
      request(BitcoinLockEstimatePurpose.Max, {
        type: "Locked",
        content: { lock_sats: quote.max_quantity },
      });
    }
  }, [
    enteredSats,
    estimateInputs,
    quote,
    selectedAmount?.entered_sats,
    walletStatus,
  ]);

  useEffect(() => {
    if (
      bitcoinAmountInput.trim() === "" &&
      selectedAmount == null &&
      defaultEstimate != null
    ) {
      const selectDefault = () =>
        defaultEstimate === minEstimate &&
        minimumSats != null &&
        minimumSats !== minEstimate.entered_sats
          ? dispatch(setBitcoinAmountInput(formatSatsForBtcInput(minimumSats)))
          : dispatch(
              bitcoinQuickAmountSelected({
                input: formatSatsForBtcInput(defaultEstimate.entered_sats),
                estimate: defaultEstimate,
              }),
            );
      return scheduleDefaultAmount(amountClearedAt, selectDefault);
    }
  }, [
    amountClearedAt,
    bitcoinAmountInput,
    dispatch,
    defaultEstimate,
    minEstimate,
    minimumSats,
    selectedAmount,
  ]);

  const refusalId = useId();
  const refusal = useSettledRefusal(
    amountValidationError,
    bitcoinAmountInput,
    amountIsValid || bitcoinAmountInput === "",
  );

  const setBitcoinAmount = (amount: string) => {
    setAmountClearedAt(amount.trim() === "" ? Date.now() : null);
    dispatch(setBitcoinAmountInput(amount));
  };

  return (
    <>
      <AssetPanel focusTarget="amount">
        {refusal === null ? (
          <AssetLabel>You pay</AssetLabel>
        ) : (
          <ScrollingLine
            aria-hidden
            data-testid="swap-amount-message"
            variant="body2"
            fontWeight={500}
            color="error.main"
          >
            {refusal}
          </ScrollingLine>
        )}
        <Box id={refusalId} aria-live="polite" sx={VISUALLY_HIDDEN}>
          {refusal}
        </Box>
        <BitcoinAmountField
          value={bitcoinAmountInput}
          describedBy={refusal === null ? undefined : refusalId}
          error={
            amountValidationError != null ||
            refusal !== null ||
            (highlightMissing && !amountIsValid)
          }
          onChange={setBitcoinAmount}
        />
        {amountEstimateError != null && (
          <ExpandableErrorDetails error={amountEstimateError} />
        )}
        {walletStatus == null ? (
          <Box sx={QUICK_AMOUNTS_SX} />
        ) : (
          <QuickAmountButtons
            quote={quote}
            walletStatus={walletStatus}
            model={model}
            onSelect={(estimate) =>
              dispatch(
                bitcoinQuickAmountSelected({
                  input: formatSatsForBtcInput(estimate.entered_sats),
                  estimate,
                }),
              )
            }
            onEnter={(sats) => setBitcoinAmount(formatSatsForBtcInput(sats))}
          />
        )}
      </AssetPanel>
      <ReceivePanel piconero={model.estimatedReceivePiconero} />
    </>
  );
}

function AddressSection({
  highlightMissing,
  moneroValidation,
  refundValidation,
}: {
  highlightMissing: boolean;
  moneroValidation: AddressValidation;
  refundValidation: AddressValidation;
}) {
  const dispatch = useAppDispatch();
  const { moneroAddress, bitcoinRefundAddress = "" } =
    useBrowserSelector(selectEndpoints);
  const moneroInvalid = moneroAddressRefused(moneroAddress, moneroValidation);

  return (
    <AddressFields
      testIds
      moneroAddress={moneroAddress}
      moneroError={
        (highlightMissing && moneroAddress.trim() === "") || moneroInvalid
      }
      moneroHelperText={
        moneroInvalid ? "Enter a valid Monero address" : undefined
      }
      onMoneroAddressChange={(address) => dispatch(setMoneroAddress(address))}
      refundAddress={bitcoinRefundAddress}
      refundError={refundValidation.valid === false}
      refundHelperText={refundValidation.error ?? undefined}
      onRefundAddressChange={(address) =>
        dispatch(setBitcoinRefundAddress(address))
      }
    />
  );
}

function LockFee({ quote }: { quote: BidQuote }) {
  const { amountEstimate } = useSwapSetupModel(quote);
  return (
    <LockFeeRow testId="swap-lock-fee">
      {amountEstimate != null ? (
        <SatsAmount amount={amountEstimate.fee_sats} />
      ) : (
        <span>Estimating…</span>
      )}
    </LockFeeRow>
  );
}

function LockFeeRow({
  children,
  testId,
}: {
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <Box
      data-testid={testId}
      sx={{ display: "flex", justifyContent: "space-between", gap: 1 }}
    >
      <span>Bitcoin Network fee, included in &quot;You pay&quot;</span>
      {children}
    </Box>
  );
}

function StartButton({
  engine,
  quote,
  moneroValidation,
  refundValidation,
  onMissing,
}: {
  engine: EngineState;
  quote: BidQuote;
  moneroValidation: AddressValidation;
  refundValidation: AddressValidation;
  onMissing: () => void;
}) {
  const dispatch = useAppDispatch();
  const model = useSwapSetupModel(quote);
  const walletStatus = useBrowserSelector(selectSpendableBitcoin);
  const bitcoinAmountInput = useBrowserSelector(selectBitcoinAmountInput);
  const startPending = useBrowserSelector(selectWebsiteStartHeld);
  const {
    maker,
    moneroNode,
    moneroAddress,
    bitcoinRefundAddress = "",
  } = useBrowserSelector(selectEndpoints);
  const [validationAnchor, setValidationAnchor] = useState<HTMLElement | null>(
    null,
  );
  const setStartError = (error: SwapSetupErrorView | null) =>
    dispatch(swapStartErrorChanged(error));
  const moneroInvalid = moneroAddressRefused(moneroAddress, moneroValidation);
  const bitcoinRefundAddressValid =
    bitcoinRefundAddress.trim() === "" || refundValidation.valid === true;
  const validating = moneroValidation.pending || refundValidation.pending;
  const addressesAreValid =
    isWidget ||
    (moneroValidation.valid === true &&
      bitcoinRefundAddressValid &&
      !validating);
  const formIsValid = model.swapIsValid && addressesAreValid;
  const validationMessage =
    bitcoinAmountInput.trim() === ""
      ? "Enter the Bitcoin amount you want to swap."
      : !isWidget && moneroAddress.trim() === ""
        ? "Enter the Monero address you want to receive your XMR at."
        : moneroInvalid
          ? moneroValidation.error
          : refundValidation.valid === false
            ? refundValidation.error
            : (model.amountEstimateError ??
              model.amountValidationError ??
              (validating
                ? "Checking the receiving and refund addresses…"
                : walletStatus == null
                  ? "Waiting for the Bitcoin wallet balance…"
                  : "Estimating the Bitcoin network fee…"));
  const endpointsMissing =
    maker.trim() === "" || (!isWidget && moneroNode.trim() === "");

  return (
    <>
      <StartArea focusTarget>
        {!formIsValid && !startPending ? (
          <Button
            variant="contained"
            fullWidth
            data-testid="swap-start"
            disabled={endpointsMissing || engine.lifecycle.phase === "dead"}
            onClick={(event) => {
              onMissing();
              setValidationAnchor(event.currentTarget);
            }}
          >
            {START_LABEL}
          </Button>
        ) : isWidget ? (
          startPending ? (
            <HeldStartButton />
          ) : (
            <Button
              variant="contained"
              fullWidth
              data-testid="swap-start"
              disabled={endpointsMissing || engine.lifecycle.phase === "dead"}
              onClick={async () => {
                if (navigator.userActivation?.isActive !== true) return;
                dispatch(websiteStartHeld(true));
                setStartError(null);
                try {
                  await engine.run(
                    websiteStartCommand(model.amountEstimate),
                  );
                } catch (error: unknown) {
                  setStartError(swapSetupErrorView(error));
                } finally {
                  dispatch(websiteStartHeld(false));
                }
              }}
            >
              Continue in extension
            </Button>
          )
        ) : (
          <EngineButton
            engine={engine}
            testId="swap-start"
            fullWidth
            disabled={endpointsMissing}
            command={() =>
              startSwapCommand({
                amountEstimate: model.amountEstimate,
                moneroNode,
                moneroAddress,
                bitcoinRefundAddress,
              })
            }
            onError={setStartError}
          >
            Review swap
          </EngineButton>
        )}
      </StartArea>
      <Popover
        open={validationAnchor != null && !formIsValid}
        anchorEl={validationAnchor}
        onClose={() => setValidationAnchor(null)}
        anchorOrigin={{ vertical: "top", horizontal: "center" }}
        transformOrigin={{ vertical: "bottom", horizontal: "center" }}
        slotProps={{ paper: { sx: { maxWidth: 360, mb: 1, borderRadius: 3 } } }}
      >
        <Alert severity="error" onClose={() => setValidationAnchor(null)}>
          {validationMessage}
        </Alert>
      </Popover>
    </>
  );
}

function startSwapCommand({
  amountEstimate,
  moneroNode,
  moneroAddress,
  bitcoinRefundAddress,
}: {
  amountEstimate: BitcoinLockAmountEstimate | null;
  moneroNode: string;
  moneroAddress: string;
  bitcoinRefundAddress: string;
}): Command {
  if (amountEstimate == null) {
    throw new Error("The Bitcoin amount has not been estimated");
  }

  return {
    cmd: "start_swap",
    args: {
      maker: makerDialAddresses(BUILD_NETWORK),
      monero_nodes: endpointUrls(moneroNode),
      btc_sats: amountEstimate.lock_sats,
      monero_receive_address: moneroAddress.trim(),
      bitcoin_refund_address: bitcoinRefundAddress.trim() || undefined,
    },
  };
}

function websiteStartCommand(
  amountEstimate: BitcoinLockAmountEstimate | null,
): WebsiteStartCommand {
  if (amountEstimate == null) {
    throw new Error("The Bitcoin amount has not been estimated");
  }

  return {
    cmd: "start_swap",
    args: { entered_sats: amountEstimate.entered_sats },
  };
}

function SwapSetupHeader() {
  return (
    <Box
      sx={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        px: 0.5,
      }}
    >
      <Typography component="h1" variant="h5" fontWeight={700}>
        Atomic Swap
      </Typography>
      <Box
        aria-label="Bitcoin to Monero"
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 0.75,
          pl: 0.75,
          pr: 1.5,
          py: 0.625,
          borderRadius: 999,
          bgcolor: "action.hover",
          boxShadow: (theme) =>
            `inset 0 1.5px 3px ${alpha(
              theme.palette.common.black,
              theme.palette.mode === "dark" ? 0.5 : 0.18,
            )}`,
          whiteSpace: "nowrap",
        }}
      >
        <BitcoinIcon sx={{ fontSize: 18, color: "#f7931a" }} />
        <Typography variant="body2" fontWeight={500}>
          Bitcoin
        </Typography>
        <ArrowForwardIcon sx={{ fontSize: 14, color: "text.secondary" }} />
        <MoneroIcon sx={{ fontSize: 18, color: "primary.main" }} />
        <Typography variant="body2" fontWeight={500}>
          Monero
        </Typography>
      </Box>
    </Box>
  );
}

function AssetLabel({ children }: { children: React.ReactNode }) {
  return (
    <Typography variant="body2" color="text.secondary" fontWeight={500}>
      {children}
    </Typography>
  );
}

const AMOUNT_FONT_SX = {
  fontSize: {
    xs: "clamp(1.45rem, 6.6vw, 1.65rem)",
    sm: "2rem",
  },
  fontWeight: 700,
  letterSpacing: "-0.03em",
} as const;

function useSettledRefusal(
  refusal: string | null,
  input: string,
  accepted: boolean,
): string | null {
  const [settled, setSettled] = useState(() =>
    refusal === null ? null : { input, text: refusal },
  );
  if (accepted && settled !== null) setSettled(null);
  useEffect(() => {
    const timer = setTimeout(
      () =>
        setSettled((shown) =>
          refusal !== null
            ? { input, text: refusal }
            :
              shown?.input === input
              ? shown
              : null,
        ),
      REFUSAL_SETTLE_MS,
    );
    return () => clearTimeout(timer);
  }, [refusal, input]);
  return accepted ? null : (settled?.text ?? null);
}

function BitcoinAmountField({
  value,
  describedBy,
  error,
  onChange,
}: {
  value: string;
  describedBy?: string;
  error: boolean;
  onChange?: (amount: string) => void;
}) {
  return (
    <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
      <TextField
        fullWidth
        variant="standard"
        placeholder="0.00"
        value={value}
        disabled={onChange === undefined}
        error={error}
        onChange={
          onChange === undefined
            ? undefined
            : (event) => onChange(event.target.value)
        }
        slotProps={{
          input: { disableUnderline: true },
          htmlInput: {
            "aria-label": "Bitcoin amount (fees included)",
            ...(describedBy === undefined
              ? {}
              : { "aria-describedby": describedBy }),
            ...(onChange === undefined ? {} : { "data-testid": "swap-sats" }),
          },
        }}
        sx={{
          minWidth: 0,
          "& .MuiInputBase-input": { p: 0, ...AMOUNT_FONT_SX },
        }}
      />
      <AssetBadge asset="BTC" />
    </Box>
  );
}

function ReceivePanel({ piconero }: { piconero: number | null }) {
  return (
    <AssetPanel>
      <AssetLabel>You receive</AssetLabel>
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 1.5,
          "& > :first-child": {
            flex: "1 0 auto",
            maxWidth: "100%",
            overflow: "visible",
            overflowWrap: "anywhere",
          },
          "& > :last-child": { marginLeft: "auto" },
        }}
      >
        <Typography
          component="div"
          sx={{
            minWidth: 0,
            flex: 1,
            overflow: "hidden",
            ...AMOUNT_FONT_SX,
            color: piconero == null ? "text.disabled" : "text.primary",
          }}
        >
          {piconero == null ? (
            "0.00"
          ) : (
            <>
              ≈{` `}
              <PiconeroAmount
                amount={piconero}
                labelStyles={{ display: "none" }}
              />
            </>
          )}
        </Typography>
        <AssetBadge asset="XMR" />
      </Box>
    </AssetPanel>
  );
}

function AddressFields({
  testIds = false,
  moneroAddress,
  moneroError,
  moneroHelperText,
  onMoneroAddressChange,
  refundAddress,
  refundError,
  refundHelperText,
  onRefundAddressChange,
}: {
  testIds?: boolean;
  moneroAddress: string;
  moneroError: boolean;
  moneroHelperText?: string;
  onMoneroAddressChange?: (address: string) => void;
  refundAddress: string;
  refundError: boolean;
  refundHelperText?: string;
  onRefundAddressChange?: (address: string) => void;
}) {
  const [refundInfoOpen, setRefundInfoOpen] = useState(false);

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 1, pt: 2 }}>
      <Typography variant="subtitle1" component="h2" fontWeight={700}>
        To this address
      </Typography>
      <TextField
        fullWidth
        hiddenLabel
        placeholder="Monero payout address"
        value={moneroAddress}
        disabled={onMoneroAddressChange === undefined}
        error={moneroError}
        helperText={moneroHelperText}
        onChange={
          onMoneroAddressChange === undefined
            ? undefined
            : (event) => onMoneroAddressChange(event.target.value)
        }
        slotProps={{
          htmlInput: testIds ? { "data-testid": "xmr-address" } : {},
        }}
      />
      <Tooltip
        title="If the swap is refunded, the Bitcoin returns to this wallet. You can optionally set a different Bitcoin address to receive it instead."
        open={refundInfoOpen}
        onOpen={() => setRefundInfoOpen(true)}
        onClose={() => setRefundInfoOpen(false)}
      >
        <Button
          variant="text"
          size="small"
          color="inherit"
          onClick={() => setRefundInfoOpen(true)}
          endIcon={<InfoOutlinedIcon sx={{ fontSize: 14 }} />}
          sx={{
            alignSelf: "flex-start",
            minWidth: 0,
            p: 0,
            color: "text.secondary",
            fontSize: (theme) => theme.typography.caption.fontSize,
            fontWeight: (theme) => theme.typography.caption.fontWeight,
            textTransform: "none",
          }}
        >
          Or, in case of a refund:
        </Button>
      </Tooltip>
      <TextField
        fullWidth
        hiddenLabel
        placeholder="Bitcoin refund address (optional)"
        value={refundAddress}
        disabled={onRefundAddressChange === undefined}
        error={refundError}
        helperText={refundHelperText}
        onChange={
          onRefundAddressChange === undefined
            ? undefined
            : (event) => onRefundAddressChange(event.target.value)
        }
        slotProps={{
          htmlInput: testIds
            ? { "data-testid": "swap-bitcoin-refund-address" }
            : {},
        }}
      />
    </Box>
  );
}

function SwapSetupNotes({ children }: { children?: React.ReactNode }) {
  return (
    <Box
      sx={{
        display: "flex",
        flexDirection: "column",
        gap: 0.5,
        mt: "auto",
        px: 0.5,
        color: "text.secondary",
        typography: "caption",
      }}
    >
      {children}
      <span>You will see the final amount before the swap starts.</span>
    </Box>
  );
}

function StartArea({
  children,
  focusTarget = false,
}: {
  children: React.ReactNode;
  focusTarget?: boolean;
}) {
  return (
    <Box
      {...(focusTarget ? setupFormAnchor("start") : {})}
      sx={{
        mt: "auto",
        "& .MuiButton-root": swapFlowActionSx,
      }}
    >
      {children}
    </Box>
  );
}

export function SwapSetupOverlay({
  content,
  children,
}: {
  content: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <Box sx={{ position: "relative", width: "100%" }}>
      <Box
        aria-hidden="true"
        inert
        sx={{ filter: "blur(2.5px)", opacity: 0.72, pointerEvents: "none" }}
      >
        {children}
      </Box>
      {content == null ? null : (
        <Box
          sx={{
            position: "absolute",
            inset: 0,
            zIndex: 1,
            display: "grid",
            placeItems: "center",
            p: { xs: 0.5, sm: 2 },
            pointerEvents: "none",
          }}
        >
          <Paper
            elevation={0}
            sx={{
              width: "100%",
              maxWidth: "28rem",
              minHeight: "9rem",
              p: { xs: 2, sm: 2.5 },
              display: "flex",
              flexDirection: "column",
              justifyContent: "center",
              borderRadius: 4,
              boxShadow: "0 8px 40px rgba(0, 0, 0, 0.18)",
              pointerEvents: "auto",
            }}
          >
            {content}
          </Paper>
        </Box>
      )}
    </Box>
  );
}

function SwapSetupForm({ children }: { children: React.ReactNode }) {
  return (
    <Box
      sx={{
        display: "flex",
        flexDirection: "column",
        gap: 2.5,
        width: "100%",
        flex: 1,
      }}
    >
      {children}
    </Box>
  );
}

function AssetPanel({
  children,
  focusTarget,
}: {
  children: React.ReactNode;
  focusTarget?: SetupFormTarget;
}) {
  return (
    <Box
      {...(focusTarget == null ? {} : setupFormAnchor(focusTarget))}
      sx={{
        minWidth: 0,
        display: "flex",
        flexDirection: "column",
        gap: 1,
        p: 2,
        borderRadius: 4,
        bgcolor: "action.hover",
      }}
    >
      {children}
    </Box>
  );
}

function AssetBadge({ asset }: { asset: "BTC" | "XMR" }) {
  const Icon = asset === "BTC" ? BitcoinIcon : MoneroIcon;

  return (
    <Box
      sx={{
        display: "flex",
        alignItems: "center",
        gap: 0.75,
        flexShrink: 0,
        py: 0.75,
        pl: 0.75,
        pr: 1.5,
        borderRadius: 999,
        bgcolor: "background.default",
      }}
    >
      <Icon
        sx={{
          fontSize: 24,
          color: asset === "BTC" ? "#f7931a" : "primary.main",
        }}
      />
      <Typography fontWeight={700}>{asset}</Typography>
    </Box>
  );
}

function QuickAmountButtons({
  quote,
  walletStatus,
  model,
  onSelect,
  onEnter,
}: {
  quote: BidQuote;
  walletStatus: SpendableBitcoin;
  model: SwapSetupModel;
  onSelect: (estimate: BitcoinLockAmountEstimate) => void;
  onEnter: (sats: number) => void;
}) {
  const minimum =
    model.minEstimate?.lock_sats === quote.min_quantity
      ? model.minEstimate
      : null;
  const maximum = model.makerMaximum;
  const maximumSats =
    maximum == null
      ? null
      : roundPresetSats(
          maximum.entered_sats,
          minimum?.entered_sats ?? maximum.entered_sats,
          maximum.entered_sats,
        );
  const balance = walletMaximumEstimate(walletStatus);
  const entered =
    model.amountValidationError == null ? null : model.enteredSats;

  function limit(
    end: QuickAmountEnd,
    sats: number | null,
    exact: BitcoinLockAmountEstimate | null,
  ) {
    if (sats == null) return null;
    const estimate = exact?.entered_sats === sats ? exact : null;
    if (
      estimate != null &&
      !amountEstimateIsValid(estimate, quote, walletStatus)
    )
      return null;

    return (
      <QuickAmountButton
        end={end}
        sats={sats}
        selected={model.amountEstimate?.entered_sats === sats}
        affordable={
          estimate != null
            ? lockWithinWalletBudget(estimate, walletStatus)
            : balance != null && sats <= balance.entered_sats
        }
        offered={
          entered != null && (end === "Min" ? entered < sats : entered > sats)
        }
        onClick={() => (estimate != null ? onSelect(estimate) : onEnter(sats))}
      />
    );
  }

  return (
    <Box sx={QUICK_AMOUNTS_SX}>
      {limit("Min", model.minimumSats, minimum)}
      {balance != null && (
        <BalanceAmountButton
          selected={model.amountEstimate?.entered_sats === balance.entered_sats}
          refusal={balanceRefusal(balance, quote, walletStatus)}
          onClick={() => onSelect(balance)}
        />
      )}
      {limit("Max", maximumSats, maximum)}
    </Box>
  );
}

function balanceRefusal(
  balance: BitcoinLockAmountEstimate,
  quote: BidQuote,
  walletStatus: SpendableBitcoin,
): string | null {
  if (amountEstimateIsValid(balance, quote, walletStatus)) return null;
  if (balance.lock_sats === 0) return "Your Bitcoin wallet is empty.";
  if (balance.lock_sats < quote.min_quantity)
    return "Your balance is below the maker's minimum.";
  if (balance.lock_sats > quote.max_quantity)
    return "Your balance is above the maker's maximum.";
  return "Your balance cannot be swapped.";
}

type QuickAmountEnd = "Min" | "Max";

function QuickAmountButton({
  end,
  sats,
  selected,
  affordable,
  offered,
  onClick,
}: {
  end: QuickAmountEnd;
  sats: number;
  selected: boolean;
  affordable: boolean;
  offered: boolean;
  onClick: () => void;
}) {
  const OfferIcon = end === "Min" ? ArrowUpwardIcon : ArrowDownwardIcon;

  return (
    <Button
      size="tiny"
      variant={selected ? "contained" : "secondary"}
      aria-pressed={selected}
      className={INSET_FOCUS}
      data-testid={end === "Min" ? "swap-amount-min" : "swap-amount-max"}
      onClick={onClick}
      sx={{
        ...QUICK_AMOUNT_BUTTON_SX,
        gridColumn: end === "Min" ? 1 : 3,
        ...(!selected && { ...QUICK_AMOUNT_IDLE_SX, fontWeight: 400 }),
        opacity: affordable ? 1 : 0.6,
        ...(offered && {
          position: "relative",
          color: "error.main",
          fontWeight: 500,
          "&::after": {
            content: '""',
            position: "absolute",
            inset: 0,
            borderRadius: "inherit",
            border: "1.5px solid currentColor",
            opacity: 0,
            pointerEvents: "none",
            animation: "quick-amount-offer 1.8s ease-in-out infinite",
          },
          "@keyframes quick-amount-offer": {
            "0%, 100%": { opacity: 0 },
            "50%": { opacity: 0.7 },
          },
          "@media (prefers-reduced-motion: reduce)": {
            "&::after": { animation: "none", opacity: 0.4 },
          },
        }),
      }}
    >
      <Box
        component="span"
        sx={{ display: "inline-flex", alignItems: "center", fontWeight: 700 }}
      >
        {offered && <OfferIcon sx={{ fontSize: "0.9rem", mr: 0.5 }} />}
        {offered ? `Use ${end} ` : `${end} `}
      </Box>
      <span>{formatSatsForBtcInput(sats)} BTC</span>
    </Button>
  );
}

function BalanceAmountButton({
  selected,
  refusal,
  onClick,
}: {
  selected: boolean;
  refusal: string | null;
  onClick: () => void;
}) {
  const pressed = selected && refusal === null;

  return (
    <ReasonButton
      size="tiny"
      variant={pressed ? "contained" : "secondary"}
      className={INSET_FOCUS}
      aria-pressed={pressed}
      disabledReason={refusal}
      data-testid="swap-amount-balance"
      onClick={onClick}
      sx={{
        ...QUICK_AMOUNT_BUTTON_SX,
        fontWeight: 700,
        ...(!pressed && QUICK_AMOUNT_IDLE_SX),
      }}
    >
      <AccountBalanceWalletOutlinedIcon sx={{ fontSize: "1rem" }} />
      My balance
    </ReasonButton>
  );
}

function HeldStartButton() {
  return (
    <Button
      variant="contained"
      fullWidth
      data-testid="swap-open-approval"
      startIcon={<CircularProgress size={16} color="inherit" />}
      onClick={openWallet}
    >
      Finish in extension
    </Button>
  );
}
