import {
  Alert,
  AlertTitle,
  Box,
  Checkbox,
  CircularProgress,
  FormControlLabel,
  Link,
  Paper,
  TextField,
  Typography,
  type AlertColor,
} from "@mui/material";
import type { ReactNode } from "react";
import { GroupedAddress } from "gui-shared/components";
import type { BitcoinWithdrawDetails } from "gui-shared/models";
import { useAppDispatch } from "gui-shared/store";
import { getBitcoinTxExplorerUrl } from "gui-shared/utils";
import type { EngineState } from "@/engine-client/useEngine";
import { FinishInPopupButton } from "@/extension/home/SwapSites";
import { exactAmount } from "@/features/past-swaps/pastSwapViews";
import {
  BITCOIN_DUST_SATS,
  formatSatsForBtcInput,
  parseBtcToSats,
} from "@/features/swap-setup/swapAmount";
import useAddressValidation from "@/features/swap-setup/useAddressValidation";
import { SwapStepBox } from "@/features/swap/SwapStepFrame";
import { BUILD_NETWORK, TESTNET } from "@/shared/lib/buildNetwork";
import ActionButton from "@/shared/ui/ActionButton";
import ReasonButton from "@/shared/ui/ReasonButton";
import SectionHeading from "@/shared/ui/SectionHeading";
import { EngineButton } from "@/shared/ui/takerCommonViews";
import { useBrowserSelector } from "@/state/store";
import { selectAnySwapDriverInitiating } from "@/state/swapsSlice";
import {
  selectShownWithdrawal,
  selectWithdrawDraft,
  withdrawDraftChanged,
  withdrawFinished,
  withdrawRequested,
} from "@/state/withdrawSlice";

const GREYED_SX = {
  "& .MuiFilledInput-root, & .MuiFilledInput-root:hover, & .MuiFilledInput-root.Mui-focused":
    { backgroundColor: "action.disabledBackground" },
  "& .MuiInputBase-input": { color: "text.secondary", cursor: "default" },
} as const;

const STEP_CONTENT_HEIGHT = 166;

const NOTICE_LINES = 3;

export function WithdrawScreen({ engine }: { engine: EngineState }) {
  const swapStarting = useBrowserSelector(selectAnySwapDriverInitiating);
  const dispatch = useAppDispatch();
  const shown = useBrowserSelector(selectShownWithdrawal);

  return (
    <Box sx={{ width: "100%", display: "grid", gap: 2 }}>
      {swapStarting && <SwapStartNotice />}
      {shown?.step.type === "Failed" && shown.step.content.maybe_published && (
        <Alert
          severity="warning"
          data-testid="withdraw-publication-warning"
          onClose={() => dispatch(withdrawFinished(shown.flowId))}
        >
          The transaction may have been published. Check Transactions before
          withdrawing again.
        </Alert>
      )}
      <WithdrawStep engine={engine} />
    </Box>
  );
}

function WithdrawStep({ engine }: { engine: EngineState }) {
  const shown = useBrowserSelector(selectShownWithdrawal);
  if (!shown) return <EnterStep engine={engine} />;
  const { step, flowId } = shown;
  switch (step.type) {
    case "Building":
      return <EnterStep engine={engine} constructing />;
    case "Confirm":
      return (
        <ConfirmStep
          engine={engine}
          details={step.content.details}
          requestId={step.content.request_id}
        />
      );
    case "Publishing":
      return (
        <ConfirmStep
          engine={engine}
          details={step.content.details}
          requestId={null}
        />
      );
    case "Published":
      return <PublishedStep flowId={flowId} details={step.content.details} />;
    case "Discarded":
      return (
        <EnterStep
          engine={engine}
          failure={
            <Notice severity="warning">
              Nobody confirmed the transaction in time. The wallet discarded it,
              and nothing was sent.
            </Notice>
          }
        />
      );
    case "Failed":
      return (
        <EnterStep
          engine={engine}
          failure={<Notice severity="error">{step.content.error}</Notice>}
        />
      );
  }
}

function EnterStep({
  engine,
  constructing = false,
  failure = null,
}: {
  engine: EngineState;
  constructing?: boolean;
  failure?: ReactNode;
}) {
  const dispatch = useAppDispatch();
  const draft = useBrowserSelector(selectWithdrawDraft);

  const address = useAddressValidation(
    engine.lifecycle.phase === "dead" ? undefined : engine.run,
    "validate_bitcoin_address",
    draft.address,
    BUILD_NETWORK,
  );
  const typedAmount = draft.amount.trim();
  const typedSats = parseBtcToSats(typedAmount);
  const amountValid = typedSats !== null && typedSats > BITCOIN_DUST_SATS;
  const amountError = !draft.all && typedAmount !== "" && !amountValid;
  const ready = address.valid === true && (draft.all || amountValid);
  const inputErrors: string[] = [];
  if (address.error !== null) inputErrors.push(address.error);
  if (amountError)
    inputErrors.push(
      `Enter an amount in BTC of at least ${formatSatsForBtcInput(BITCOIN_DUST_SATS + 1)}.`,
    );

  return (
    <StepCard
      phase={constructing ? "constructing" : "details"}
      notice={
        inputErrors.length > 0 ? (
          <>
            {failure}
            <Notice severity="error">
              {inputErrors.map((error) => (
                <Box key={error}>{error}</Box>
              ))}
            </Notice>
          </>
        ) : constructing ? (
          <Notice severity="info">
            The wallet is constructing the transaction. Nothing is sent yet.
          </Notice>
        ) : (
          failure
        )
      }
      buttons={
        <ActionButton
          variant="contained"
          disabledReason={
            ready ? null : "Enter a Bitcoin address and an amount first."
          }
          loading={constructing}
          busyStatus="Constructing the transaction"
          onInvoke={async () => {
            dispatch(
              withdrawRequested(
                draft.address.trim(),
                draft.all ? null : typedSats,
              ),
            );
          }}
          data-testid="withdraw-construct"
        >
          Construct transaction
        </ActionButton>
      }
    >
      <WithdrawField
        label="Bitcoin address"
        testId="withdraw-address"
        value={draft.address}
        greyed={constructing}
        monospace
        error={address.valid === false}
        onChange={(value) => dispatch(withdrawDraftChanged({ address: value }))}
      />
      <Box sx={{ display: "grid", gap: 0.5 }}>
        <WithdrawField
          label="Amount (BTC)"
          testId="withdraw-amount"
          value={draft.all ? "" : draft.amount}
          placeholder={draft.all ? "Whole balance" : "0.00"}
          greyed={constructing || draft.all}
          error={amountError}
          onChange={(value) =>
            dispatch(withdrawDraftChanged({ amount: value }))
          }
        />
        <FormControlLabel
          label="Withdraw the whole balance"
          data-testid="withdraw-all"
          control={
            <Checkbox
              size="small"
              checked={draft.all}
              disabled={constructing}
              onChange={(event) =>
                dispatch(withdrawDraftChanged({ all: event.target.checked }))
              }
            />
          }
        />
      </Box>
    </StepCard>
  );
}

function ConfirmStep({
  engine,
  details,
  requestId,
}: {
  engine: EngineState;
  details: BitcoinWithdrawDetails;
  requestId: string | null;
}) {
  return (
    <StepCard
      phase={requestId === null ? "publishing" : "confirm"}
      notice={
        requestId === null && (
          <Notice severity="info">
            The wallet is publishing the transaction.
          </Notice>
        )
      }
      buttons={
        requestId === null ? (
          <ReasonButton
            variant="contained"
            busy
            endIcon={<CircularProgress size={24} color="inherit" />}
            data-testid="withdraw-publish"
          >
            Publish
          </ReasonButton>
        ) : (
          <>
            <EngineButton
              engine={engine}
              testId="withdraw-discard"
              variant="outlined"
              command={() => ({
                cmd: "resolve_withdraw",
                args: { request_id: requestId, accept: false },
              })}
            >
              Discard
            </EngineButton>
            <EngineButton
              engine={engine}
              testId="withdraw-publish"
              command={() => ({
                cmd: "resolve_withdraw",
                args: { request_id: requestId, accept: true },
              })}
            >
              Publish
            </EngineButton>
          </>
        )
      }
    >
      <TransactionFacts details={details} />
    </StepCard>
  );
}

function PublishedStep({
  flowId,
  details,
}: {
  flowId: string;
  details: BitcoinWithdrawDetails;
}) {
  const dispatch = useAppDispatch();

  return (
    <StepCard
      phase="published"
      notice={<Notice severity="success">The transaction is published.</Notice>}
      buttons={
        <ActionButton
          variant="contained"
          onInvoke={async () => {
            dispatch(withdrawFinished(flowId));
          }}
          data-testid="withdraw-done"
        >
          Done
        </ActionButton>
      }
    >
      <TransactionFacts details={details} published />
    </StepCard>
  );
}

function StepCard({
  phase,
  notice,
  buttons,
  children,
}: {
  phase: "details" | "constructing" | "confirm" | "publishing" | "published";
  notice: ReactNode;
  buttons: ReactNode;
  children: ReactNode;
}) {
  return (
    <Paper
      variant="outlined"
      sx={{ p: 2.5, display: "grid", gap: 1.5 }}
      data-testid="withdraw-step"
      data-phase={phase}
    >
      <SectionHeading>Withdraw Bitcoin</SectionHeading>
      <Box
        sx={{
          minHeight: STEP_CONTENT_HEIGHT,
          display: "grid",
          alignContent: "start",
          gap: 1.5,
        }}
      >
        {children}
      </Box>
      <NoticePlace>{notice}</NoticePlace>
      <Box sx={{ display: "flex", justifyContent: "flex-end", gap: 1 }}>
        {buttons}
      </Box>
    </Paper>
  );
}

function SwapStartNotice() {
  return (
    <Alert
      severity="info"
      data-testid="withdraw-swap-start"
      action={<FinishInPopupButton testId="withdraw-swap-start-open" />}
    >
      <AlertTitle>A swap is about to start</AlertTitle>
      It can use the same Bitcoin as a withdrawal. A withdrawal of that Bitcoin
      stops the swap.
    </Alert>
  );
}

function WithdrawField({
  label,
  testId,
  value,
  greyed,
  monospace = false,
  placeholder,
  error = false,
  onChange,
}: {
  label: string;
  testId: string;
  value: string;
  greyed: boolean;
  monospace?: boolean;
  placeholder?: string;
  error?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <TextField
      fullWidth
      label={label}
      value={value}
      placeholder={placeholder}
      error={error}
      onChange={greyed ? undefined : (event) => onChange(event.target.value)}
      slotProps={{
        inputLabel: { shrink: true },
        htmlInput: {
          readOnly: greyed,
          "data-testid": testId,
          "data-greyed": greyed,
          style: monospace ? { fontFamily: "monospace" } : undefined,
        },
      }}
      sx={greyed ? GREYED_SX : undefined}
    />
  );
}

function TransactionFacts({
  details,
  published = false,
}: {
  details: BitcoinWithdrawDetails;
  published?: boolean;
}) {
  return (
    <SwapStepBox testId="withdraw-facts">
      <Box
        component="dl"
        sx={{ m: 0, display: "flex", flexDirection: "column", gap: 0.5 }}
      >
        <TransactionFact
          label="Bitcoin address"
          testId="withdraw-to"
          value={details.address}
          monospace
          grouped
        />
        <TransactionFact
          label="Receives"
          testId="withdraw-receives"
          value={exactAmount(details.amount_sats, 8)}
          unit=" BTC"
        />
        <TransactionFact
          label="Network fee"
          testId="withdraw-fee"
          value={exactAmount(details.fee_sats, 8)}
          unit=" BTC"
        />
        <TransactionFact
          label="Transaction hash"
          testId="withdraw-txid"
          value={details.txid}
          monospace
          href={
            published
              ? getBitcoinTxExplorerUrl(details.txid, TESTNET)
              : undefined
          }
        />
      </Box>
    </SwapStepBox>
  );
}

function TransactionFact({
  label,
  testId,
  value,
  unit = "",
  monospace = false,
  grouped = false,
  href,
}: {
  label: string;
  testId: string;
  value: string;
  unit?: string;
  monospace?: boolean;
  grouped?: boolean;
  href?: string;
}) {
  return (
    <Box
      sx={{
        display: "flex",
        alignItems: "baseline",
        flexWrap: "wrap",
        columnGap: 2,
      }}
    >
      <Typography
        component="dt"
        variant="body1"
        color="text.secondary"
        sx={{ flex: "none" }}
      >
        {label}
      </Typography>
      <Typography
        component="dd"
        variant={monospace ? "body2" : "body1"}
        sx={{
          m: 0,
          ml: "auto",
          minWidth: 0,
          overflowWrap: "anywhere",
          fontVariantNumeric: "tabular-nums",
          fontFamily: monospace ? "monospace" : undefined,
        }}
      >
        {href === undefined ? (
          <span data-testid={testId}>
            {grouped ? <GroupedAddress address={value} /> : value}
          </span>
        ) : (
          <Link
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            color="inherit"
            underline="always"
            data-testid={testId}
          >
            {value}
          </Link>
        )}
        {unit}
      </Typography>
    </Box>
  );
}

function NoticePlace({ children }: { children: ReactNode }) {
  return (
    <Box sx={{ position: "relative" }}>
      <Alert severity="info" aria-hidden sx={{ visibility: "hidden" }}>
        {Array.from({ length: NOTICE_LINES }, (_, line) => (
          <br key={line} />
        ))}
      </Alert>
      <Box sx={{ position: "absolute", inset: 0, overflowY: "auto" }}>
        {children}
      </Box>
    </Box>
  );
}

function Notice({
  severity,
  children,
}: {
  severity: AlertColor;
  children: ReactNode;
}) {
  return (
    <Alert severity={severity} data-testid="withdraw-notice">
      {children}
    </Alert>
  );
}
