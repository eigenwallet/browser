import { useState, useEffect, useRef } from "react";
import { host } from "#host/host.ts";
import {
  PendingLockBitcoinApprovalRequest,
  TauriSwapProgressEventContent,
} from "#models/tauriModelExt.ts";
import {
  SatsAmount,
  PiconeroAmount,
} from "#renderer/components/other/Units.tsx";
import {
  Alert,
  AlertTitle,
  Box,
  Typography,
  Paper,
  Divider,
  Theme,
  Link,
} from "@mui/material";
import {
  useActiveSwapId,
  usePendingLockBitcoinApproval,
  useAppSelector,
} from "#store/hooks.ts";
import {
  getExchangeRate,
  getMarkup,
  satsToBtc,
} from "#utils/conversionUtils.ts";
import { getSwapSetupRateWarning } from "#utils/swapSetupMarkup.ts";
import PromiseInvokeButton from "#renderer/components/PromiseInvokeButton.tsx";
import CircularProgressWithSubtitle from "../components/CircularProgressWithSubtitle";
import CheckIcon from "@mui/icons-material/Check";
import ArrowRightAltIcon from "@mui/icons-material/ArrowRightAlt";
import TruncatedText from "#renderer/components/other/TruncatedText.tsx";
import OnChainStorageFeeLabel from "#renderer/components/other/OnChainStorageFeeLabel.tsx";
import { parseOfferExpiration } from "#utils/protocolValues.ts";
import SwapSetupMarkupWarningDialog from "./SwapSetupMarkupWarningDialog";

/// A hook that returns the LockBitcoin confirmation request for the active swap
/// Returns null if no confirmation request is found
function useActiveLockBitcoinApprovalRequest(): PendingLockBitcoinApprovalRequest | null {
  const approvals = usePendingLockBitcoinApproval();
  const activeSwapId = useActiveSwapId();

  return (
    approvals?.find((r) => r.request.content.swap_id === activeSwapId) || null
  );
}

type SwapSetupInflightPageProps =
  TauriSwapProgressEventContent<"SwapSetupInflight"> & {
    lockBitcoinApprovalMode?: "embedded" | "waiting";
  };

export default function SwapSetupInflightPage({
  btc_lock_amount,
  lockBitcoinApprovalMode = "embedded",
}: SwapSetupInflightPageProps) {
  if (lockBitcoinApprovalMode === "waiting") {
    return <NegotiatingOffer btcLockAmount={btc_lock_amount} />;
  }

  return <EmbeddedLockBitcoinApproval btcLockAmount={btc_lock_amount} />;
}

function EmbeddedLockBitcoinApproval({
  btcLockAmount,
}: {
  btcLockAmount: number;
}) {
  const request = useActiveLockBitcoinApprovalRequest();

  if (request == null) {
    return <NegotiatingOffer btcLockAmount={btcLockAmount} />;
  }

  return <LockBitcoinApprovalContent request={request} />;
}

function NegotiatingOffer({ btcLockAmount }: { btcLockAmount: number }) {
  return (
    <Box
      sx={{
        height: 200,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <CircularProgressWithSubtitle
        description={
          <>
            Negotiating offer for <SatsAmount amount={btcLockAmount} />
          </>
        }
      />
    </Box>
  );
}

export function useOfferCountdown(request: PendingLockBitcoinApprovalRequest) {
  const [timeLeft, setTimeLeft] = useState<number>(0);
  const expiration =
    request.request_status.state === "Pending"
      ? parseOfferExpiration(request.request_status.content.expiration_ts)
      : null;
  const expirationTs = expiration?.type === "valid" ? expiration.seconds : null;

  useEffect(() => {
    if (expirationTs == null) {
      return;
    }

    const expiresAtMs = expirationTs * 1000;

    const tick = () => {
      const remainingMs = Math.max(expiresAtMs - Date.now(), 0);
      setTimeLeft(Math.ceil(remainingMs / 1000));
    };

    tick();
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [expirationTs]);

  return { expiration, timeLeft };
}

export function lockBitcoinApprovalTerms(
  details: PendingLockBitcoinApprovalRequest["request"]["content"],
  xmrBtcRate: number | null,
) {
  const { btc_lock_amount, xmr_receive_amount, btc_amnesty_amount } = details;
  const makerRate = getExchangeRate(
    btc_lock_amount,
    Number(xmr_receive_amount),
  );

  return {
    markupPercent: xmrBtcRate != null ? getMarkup(makerRate, xmrBtcRate) : null,
    guaranteedRefundPercent:
      ((btc_lock_amount - btc_amnesty_amount) / btc_lock_amount) * 100,
    depositPercent: (btc_amnesty_amount / btc_lock_amount) * 100,
    hasDeposit: btc_amnesty_amount > 0,
  };
}

export function resolveLockBitcoinApproval(
  requestId: string,
  approve: boolean,
): Promise<unknown> {
  return host().swap.resolveApproval(requestId, approve as unknown as object);
}

export function LockBitcoinApprovalContent({
  request,
  maker,
  showProtocolDetails = true,
}: {
  request: PendingLockBitcoinApprovalRequest;
  maker?: string;
  showProtocolDetails?: boolean;
}) {
  const xmrBtcRate = useAppSelector((state) => state.rates.xmrBtcRate);
  const quote = useAppSelector((state) => state.swap.state?.quote ?? null);
  const [acknowledgedWarningRequestId, setAcknowledgedWarningRequestId] =
    useState<string | null>(null);
  const { expiration, timeLeft } = useOfferCountdown(request);

  const actionsRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    actionsRef.current?.scrollIntoView({
      block: "nearest",
      behavior: "smooth",
    });
  }, [request.request_id]);

  const {
    btc_lock_amount,
    btc_network_fee,
    btc_apollo_fee,
    monero_receive_pool,
    xmr_receive_amount,
    cancel_timelock,
    punish_timelock,
  } = request.request.content;
  const { markupPercent, guaranteedRefundPercent, depositPercent, hasDeposit } =
    lockBitcoinApprovalTerms(request.request.content, xmrBtcRate);
  const makerRate = getExchangeRate(
    btc_lock_amount,
    Number(xmr_receive_amount),
  );

  const quotedRate = quote != null ? satsToBtc(quote.price) : null;
  // Add one piconero to remove the maker's truncation error.
  const rateForWarning = getExchangeRate(
    btc_lock_amount,
    Number(xmr_receive_amount) + 1,
  );
  const rateWarning = getSwapSetupRateWarning({
    quotedRate,
    offeredRate: rateForWarning,
    marketRate: xmrBtcRate,
  });
  const deny = () => resolveLockBitcoinApproval(request.request_id, false);

  return (
    <Box
      sx={{
        display: "flex",
        flexDirection: "column",
        alignItems: "space-between",
        justifyContent: "space-between",
        height: "100%",
        flex: 1,
        containerType: "inline-size",
        minWidth: 0,
      }}
    >
      {/* Grid layout for perfect alignment */}
      <Box
        sx={{
          display: "flex",
          flexDirection: { xs: "column", "@640": "row" },
          gap: "1.5rem",
          alignItems: "stretch",
          justifyContent: "space-between",
          minWidth: 0,
        }}
      >
        {/* Row 1: Bitcoin box */}
        <Box sx={{ height: "100%", flex: "1 1 auto", minWidth: 0 }}>
          <BitcoinMainBox
            btc_lock_amount={btc_lock_amount}
            btc_network_fee={btc_network_fee}
            btc_apollo_fee={btc_apollo_fee}
          />
        </Box>

        {/* Row 1: Animated arrow */}
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <AnimatedArrow />
        </Box>

        {/* Row 1: Monero main box */}
        <Box sx={{ flex: "1 1 auto", minWidth: 0 }}>
          <MoneroMainBox
            monero_receive_pool={monero_receive_pool}
            xmr_receive_amount={xmr_receive_amount}
          />
        </Box>
      </Box>

      {/* Info section: Rate and Refund details */}
      <Paper
        elevation={2}
        sx={{
          p: 2,
          mt: 2,
          bgcolor: "background.paper",
          borderRadius: 1,
        }}
      >
        {showProtocolDetails && (
          <>
            <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
              {maker != null && (
                <Typography variant="body2">
                  Maker:{" "}
                  <Typography
                    component="span"
                    variant="body2"
                    sx={{ fontFamily: "monospace", overflowWrap: "anywhere" }}
                  >
                    {maker}
                  </Typography>
                </Typography>
              )}
              <Typography variant="body2">
                Cancel timelock: {cancel_timelock} blocks
              </Typography>
              <Typography variant="body2">
                Punish timelock: {punish_timelock} blocks
              </Typography>
            </Box>
            <Divider sx={{ my: 1.5 }} />
          </>
        )}
        {markupPercent != null && (
          <>
            <Typography variant="body2">
              Rate: {Math.abs(markupPercent).toFixed(1)}%{" "}
              {markupPercent >= 0 ? "above" : "below"} market
            </Typography>
            <Divider sx={{ my: 1.5 }} />
          </>
        )}
        {hasDeposit ? (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
            <Box
              sx={{
                p: 1.5,
                bgcolor: (theme) => theme.palette.success.main + "15",
                borderRadius: 1,
                borderLeft: 3,
                borderColor: "success.main",
              }}
            >
              <Typography
                variant="body2"
                sx={{ fontWeight: 500, color: "success.main" }}
              >
                {guaranteedRefundPercent.toFixed(0)}% refund cryptographically
                guaranteed
              </Typography>
            </Box>
            <Box
              sx={{
                p: 1.5,
                bgcolor: (theme) => theme.palette.info.main + "15",
                borderRadius: 1,
                borderLeft: 3,
                borderColor: "info.main",
              }}
            >
              <Typography
                variant="body2"
                sx={{ fontWeight: 500, color: "info.main" }}
              >
                {depositPercent.toFixed(0)}% anti-spam deposit
              </Typography>
              <Typography
                variant="caption"
                color="text.secondary"
                sx={{ display: "block", mt: 0.5 }}
              >
                └ Cannot be withheld for successful swaps
              </Typography>
              <Typography
                variant="caption"
                color="text.secondary"
                sx={{ display: "block", mt: 0.5 }}
              >
                └ Almost always returned with your refund
              </Typography>
              <Typography
                variant="caption"
                color="text.secondary"
                sx={{ display: "block", mt: 0.5 }}
              >
                └ Rarely not released for suspected spam; never goes to the
                maker
              </Typography>
              <Typography
                variant="caption"
                color="text.secondary"
                sx={{ display: "block", mt: 0.5 }}
              >
                └{" "}
                <Link
                  href={
                    "https://docs.eigenwallet.org/advanced/anti_spam_deposit"
                  }
                  target="_blank"
                >
                  Read more in the docs
                </Link>
              </Typography>
            </Box>
          </Box>
        ) : (
          <Box
            sx={{
              p: 1.5,
              bgcolor: (theme) => theme.palette.success.main + "15",
              borderRadius: 1,
              borderLeft: 3,
              borderColor: "success.main",
            }}
          >
            <Typography
              variant="body2"
              sx={{ fontWeight: 500, color: "success.main" }}
            >
              Full refund if swap fails (guaranteed)
            </Typography>
          </Box>
        )}
      </Paper>

      <Box
        ref={actionsRef}
        sx={{
          marginTop: 4,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 1.5,
        }}
      >
        <Box sx={{ display: "flex", justifyContent: "center", gap: 2 }}>
          <PromiseInvokeButton
            data-testid="lock-bitcoin-deny"
            variant="text"
            size="large"
            sx={(theme) => ({ color: theme.palette.text.secondary })}
            onInvoke={deny}
            contextRequirement={false}
            displayErrorSnackbar
          >
            Cancel
          </PromiseInvokeButton>

          <PromiseInvokeButton
            data-testid="lock-bitcoin-confirm"
            variant="contained"
            color="primary"
            size="large"
            onInvoke={() =>
              resolveLockBitcoinApproval(request.request_id, true)
            }
            contextRequirement={false}
            displayErrorSnackbar
            endIcon={<CheckIcon />}
          >
            Start swap
          </PromiseInvokeButton>
        </Box>
        {expiration?.type === "invalid" ? (
          <Alert severity="error">
            <AlertTitle>The offer expiry is invalid</AlertTitle>
            {expiration.error}
          </Alert>
        ) : (
          <Typography
            variant="caption"
            sx={{
              textAlign: "center",
              color: (theme) => theme.palette.text.secondary,
            }}
          >
            {`Offer expires in ${timeLeft}s`}
          </Typography>
        )}
      </Box>

      {rateWarning != null && (
        <SwapSetupMarkupWarningDialog
          open={acknowledgedWarningRequestId !== request.request_id}
          warning={rateWarning}
          onContinue={() => setAcknowledgedWarningRequestId(request.request_id)}
          onDeny={deny}
          quotedRate={quotedRate}
          offeredRate={makerRate}
          timeLeft={timeLeft}
        />
      )}
    </Box>
  );
}

/**
 * Pure presentational components -------------------------------------------------
 * They live in the same file to avoid additional imports yet keep
 * JSX for the main page tidy. All styling values are kept identical
 * to their previous inline counterparts so that the visual appearance
 * stays exactly the same while making the code easier to reason about.
 */

interface BitcoinSendSectionProps {
  btc_lock_amount: number;
  btc_network_fee: number;
  btc_apollo_fee?: number;
}

function BitcoinMainBox({
  btc_lock_amount,
  btc_network_fee,
  btc_apollo_fee,
}: BitcoinSendSectionProps) {
  return (
    <Box
      sx={{
        position: "relative",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        gap: 1,
      }}
    >
      <Box
        sx={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          padding: 1.5,
          border: 1,
          gap: "0.5rem 1rem",
          borderColor: "warning.main",
          borderRadius: 1,
          flexGrow: 1,
          backgroundColor: (theme) => theme.palette.warning.light + "10",
          background: (theme) =>
            `linear-gradient(135deg, ${theme.palette.warning.light}20, ${theme.palette.warning.light}05)`,
        }}
      >
        <Typography
          variant="body1"
          sx={(theme) => ({
            color: theme.palette.text.primary,
            fontWeight: 700,
            letterSpacing: 0.5,
          })}
        >
          You send
        </Typography>
        <Typography
          variant="h5"
          sx={(theme) => ({
            fontWeight: "bold",
            color: theme.palette.warning.dark,
            textShadow: "0 1px 2px rgba(0,0,0,0.1)",
          })}
        >
          <SatsAmount amount={btc_lock_amount} />
        </Typography>
      </Box>

      {/* Network fee box attached to the bottom */}
      <Box
        sx={{
          padding: "0.25rem 0.75rem",
          backgroundColor: (theme) => theme.palette.warning.main,
          color: (theme) => theme.palette.warning.contrastText,
          borderRadius: "4px",
          fontSize: "0.75rem",
          fontWeight: 600,
          boxShadow: "0 2px 4px rgba(0,0,0,0.1)",
          whiteSpace: "nowrap",
          zIndex: 1,
        }}
      >
        Network fee: <SatsAmount amount={btc_network_fee} />
      </Box>

      {/* Box for the Apollo transaction fee */}
      {btc_apollo_fee != null && (
        <Box
          data-testid="on-chain-storage-fee"
          sx={{
            padding: "0.25rem 0.75rem",
            backgroundColor: (theme) => theme.palette.warning.main,
            color: (theme) => theme.palette.warning.contrastText,
            borderRadius: "4px",
            fontSize: "0.75rem",
            fontWeight: 600,
            boxShadow: "0 2px 4px rgba(0,0,0,0.1)",
            whiteSpace: "nowrap",
            zIndex: 1,
          }}
        >
          <OnChainStorageFeeLabel />: <SatsAmount amount={btc_apollo_fee} />
        </Box>
      )}
    </Box>
  );
}

interface PoolBreakdownProps {
  monero_receive_pool: Array<{
    address: string;
    label: string;
    percentage: number;
  }>;
  xmr_receive_amount: number;
}

const PoolBreakdown = ({
  monero_receive_pool,
  xmr_receive_amount,
}: PoolBreakdownProps) => {
  // Find the pool entry with the highest percentage to exclude it (since it's shown in main box)
  const highestPercentagePool = monero_receive_pool.reduce((prev, current) =>
    prev.percentage > current.percentage ? prev : current,
  );

  // Filter out the highest percentage pool since it's already displayed in the main box
  const remainingPools = monero_receive_pool.filter(
    (pool) => pool !== highestPercentagePool,
  );

  return (
    <Box
      sx={{ display: "flex", flexDirection: "column", gap: 1, width: "100%" }}
    >
      {remainingPools.map((pool) => (
        <Box
          key={pool.address}
          sx={{
            display: "flex",
            justifyContent: "flex-start",
            alignItems: "stretch",
            padding: pool.percentage >= 0.05 ? 1.5 : "0.25rem 0.75rem",
            border: 1,
            borderColor:
              pool.percentage >= 0.05 ? "success.main" : "success.light",
            borderRadius: 1,
            backgroundColor: (theme) =>
              pool.percentage >= 0.05
                ? theme.palette.success.light + "10"
                : theme.palette.action.hover,
            width: "100%", // Ensure full width
            minWidth: 0,
            opacity: pool.percentage >= 0.05 ? 1 : 0.75,
            animation:
              pool.percentage >= 0.05
                ? "poolPulse 2s ease-in-out infinite"
                : "none",
            "@keyframes poolPulse": {
              "0%": {
                transform: "scale(1)",
                opacity: 1,
              },
              "50%": {
                transform: "scale(1.02)",
                opacity: 0.95,
              },
              "100%": {
                transform: "scale(1)",
                opacity: 1,
              },
            },
          }}
        >
          <Box
            sx={{
              display: "flex",
              flexDirection: "column",
              justifyContent: "center",
              gap: 0.5,
              flex: "1 1 0",
              minWidth: 0,
            }}
          >
            <Typography
              variant="body2"
              sx={(theme) => ({
                color: theme.palette.text.primary,
                fontSize: "0.75rem",
                fontWeight: 600,
              })}
            >
              {pool.label === "user address" ? "Your Wallet" : pool.label}
            </Typography>
            {pool.label === "user address" && (
              <Typography
                variant="body2"
                sx={{
                  fontFamily: "monospace",
                  fontSize: "0.75rem",
                  color: (theme) => theme.palette.text.secondary,
                }}
              >
                <TruncatedText truncateMiddle limit={15}>
                  {pool.address}
                </TruncatedText>
              </Typography>
            )}
          </Box>
          <Box
            sx={{
              display: "flex",
              flexDirection: "column",
              alignItems: "flex-end",
              gap: 0.5,
              flex: "0 0 auto",
              minWidth: 140,
              justifyContent: "center",
            }}
          >
            {pool.percentage >= 0.05 && (
              <Typography
                variant="body2"
                sx={(theme) => ({
                  fontWeight: "bold",
                  color: theme.palette.success.main,
                  fontSize: "0.875rem",
                  whiteSpace: "nowrap",
                })}
              >
                <PiconeroAmount
                  amount={pool.percentage * Number(xmr_receive_amount)}
                />
              </Typography>
            )}
            <Typography
              variant="caption"
              sx={(theme) => ({
                color: theme.palette.text.secondary,
                whiteSpace: "nowrap",
              })}
            >
              {pool.percentage * 100}%
            </Typography>
          </Box>
        </Box>
      ))}
    </Box>
  );
};

interface MoneroReceiveSectionProps {
  monero_receive_pool: PoolBreakdownProps["monero_receive_pool"];
  xmr_receive_amount: number;
}

const MoneroMainBox = ({
  monero_receive_pool,
  xmr_receive_amount,
}: MoneroReceiveSectionProps) => {
  // Find the pool entry with the highest percentage
  const highestPercentagePool = monero_receive_pool.reduce((prev, current) =>
    prev.percentage > current.percentage ? prev : current,
  );

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
      <Box
        sx={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          padding: 1.5,
          border: 1,
          gap: "0.5rem 1rem",
          borderColor: "success.main",
          borderRadius: 1,
          backgroundColor: (theme) => theme.palette.success.light + "10",
          background: (theme) =>
            `linear-gradient(135deg, ${theme.palette.success.light}20, ${theme.palette.success.light}05)`,
          flex: "1 1 0",
        }}
      >
        <Typography
          variant="body1"
          sx={(theme) => ({
            color: theme.palette.text.primary,
            fontWeight: 700,
            letterSpacing: 0.5,
          })}
        >
          You receive
        </Typography>
        <Box
          sx={{
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-end",
            justifyContent: "center",
          }}
        >
          <Typography
            variant="h5"
            sx={(theme) => ({
              fontWeight: "bold",
              color: theme.palette.success.dark,
              textShadow: "0 1px 2px rgba(0,0,0,0.1)",
            })}
          >
            <PiconeroAmount
              amount={
                highestPercentagePool.percentage * Number(xmr_receive_amount)
              }
            />
          </Typography>
        </Box>
      </Box>

      {/* Secondary Monero content attached to the bottom */}
      <MoneroSecondaryContent
        monero_receive_pool={monero_receive_pool}
        xmr_receive_amount={xmr_receive_amount}
      />
    </Box>
  );
};

const MoneroSecondaryContent = ({
  monero_receive_pool,
  xmr_receive_amount,
}: MoneroReceiveSectionProps) => (
  <PoolBreakdown
    monero_receive_pool={monero_receive_pool}
    xmr_receive_amount={xmr_receive_amount}
  />
);

// Arrow animation styling extracted for reuse
const arrowSx = {
  fontSize: "3rem",
  color: (theme: Theme) => theme.palette.primary.main,
  animation: "slideArrow 2s infinite",
  "@keyframes slideArrow": {
    "0%": {
      opacity: 0.6,
      transform: "translateX(-8px)",
    },
    "50%": {
      opacity: 1,
      transform: "translateX(8px)",
    },
    "100%": {
      opacity: 0.6,
      transform: "translateX(-8px)",
    },
  },
} as const;

const AnimatedArrow = () => (
  <Box
    sx={{
      display: "flex",
      alignItems: "flex-start",
      justifyContent: "center",
      alignSelf: "center",
      flex: "0 0 auto",
      transform: { xs: "rotate(90deg)", "@640": "rotate(0deg)" },
    }}
  >
    <ArrowRightAltIcon sx={arrowSx} />
  </Box>
);
