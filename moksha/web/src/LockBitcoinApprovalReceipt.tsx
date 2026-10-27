import { swapFlowActionSx, swapFlowActionsSx } from "./SwapFlowCard";
import useFocusedApproval, { approvalIsFocused } from "./useFocusedApproval";
import CheckIcon from "@mui/icons-material/Check";
import SavingsOutlined from "@mui/icons-material/SavingsOutlined";
import ScheduleOutlined from "@mui/icons-material/ScheduleOutlined";
import ShieldOutlined from "@mui/icons-material/ShieldOutlined";
import TimerOutlined from "@mui/icons-material/TimerOutlined";
import {
  Alert,
  AlertTitle,
  Box,
  Button,
  Divider,
  Link,
  Typography,
} from "@mui/material";
import {
  lockBitcoinApprovalTerms,
  MoneroIcon,
  PiconeroAmount,
  PromiseInvokeButton,
  resolveLockBitcoinApproval,
  SatsAmount,
  useOfferCountdown,
} from "gui-shared/components";
import type { PendingLockBitcoinApprovalRequest } from "gui-shared/models";
import { useEffect, useRef, type ReactNode } from "react";
import { usesExtension, openExtensionWallet } from "./extensionTransport";

export default function LockBitcoinApprovalReceipt({
  request,
}: {
  request: PendingLockBitcoinApprovalRequest;
}) {
  const { expiration, timeLeft } = useOfferCountdown(request);
  const reviewed = useFocusedApproval(request.request_id);
  const details = request.request.content;
  const { hasDeposit } = lockBitcoinApprovalTerms(details, null);
  const shares = refundShares(
    details.btc_lock_amount,
    details.btc_amnesty_amount,
  );
  const pools = [...details.monero_receive_pool].sort(
    (left, right) => right.percentage - left.percentage,
  );
  const [mainPool, ...otherPools] = pools;
  const receive = Number(details.xmr_receive_amount);

  const actionsRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    actionsRef.current?.scrollIntoView({
      block: "nearest",
      behavior: "smooth",
    });
  }, [request.request_id]);

  return (
    <Box
      data-testid="lock-bitcoin-receipt"
      sx={{ display: "flex", flexDirection: "column", gap: 2.5, flex: 1 }}
    >
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 1,
        }}
      >
        <Typography component="h2" variant="h5" fontWeight={700}>
          Swap offer
        </Typography>
        {expiration?.type === "invalid" ? null : (
          <Box
            role="timer"
            data-testid="lock-bitcoin-expiry"
            sx={{
              display: "inline-flex",
              alignItems: "center",
              gap: 0.75,
              py: 0.5,
              pl: 1,
              pr: 1.5,
              borderRadius: 999,
              bgcolor: "action.hover",
              fontWeight: 500,
              fontSize: "0.875rem",
              fontVariantNumeric: "tabular-nums",
            }}
          >
            <TimerOutlined sx={{ fontSize: 18 }} />
            Offer ends in {timeLeft} s
          </Box>
        )}
      </Box>
      {expiration?.type === "invalid" && (
        <Alert severity="error">
          <AlertTitle>The offer end time is not valid</AlertTitle>
          {expiration.error}
        </Alert>
      )}

      <Box
        component="dl"
        sx={{ m: 0, display: "flex", flexDirection: "column", gap: 1.25 }}
      >
        <ReceiptRow label="You send">
          <SatsAmount amount={details.btc_lock_amount} />
        </ReceiptRow>
        <ReceiptRow label="Network fee">
          <SatsAmount amount={details.btc_network_fee} />
        </ReceiptRow>
        <Divider />
        <ReceiptRow label="Total from your wallet" strong>
          <span data-testid="lock-bitcoin-total">
            <SatsAmount
              amount={details.btc_lock_amount + details.btc_network_fee}
            />
          </span>
        </ReceiptRow>
      </Box>

      <Box sx={{ overflowWrap: "anywhere" }}>
        <Typography variant="body2" fontWeight={700}>
          Monero receiving addresses
        </Typography>
        {pools.map((pool) => (
          <Typography
            key={pool.address}
            variant="body2"
            sx={{ fontFamily: "monospace" }}
          >
            {pool.address} ({pool.percentage * 100}%)
          </Typography>
        ))}
      </Box>

      <Box>
        <Typography variant="body2" color="text.secondary">
          You receive
        </Typography>
        <Box
          sx={{
            mt: 0.5,
            display: "flex",
            alignItems: "center",
            gap: 1,
            fontSize: { xs: "1.75rem", sm: "2rem" },
            fontWeight: 700,
            letterSpacing: "-0.02em",
            lineHeight: 1.2,
            overflowWrap: "anywhere",
          }}
        >
          <MoneroIcon sx={{ fontSize: "0.9em", color: "primary.main" }} />
          <span data-testid="lock-bitcoin-receive">
            <PiconeroAmount amount={mainPool.percentage * receive} />
          </span>
        </Box>
        {otherPools.length > 0 && (
          <Box
            component="ul"
            sx={{ listStyle: "none", m: 0, mt: 1, p: 0, pl: 4 }}
          >
            {otherPools.map((pool) => (
              <Box
                component="li"
                key={pool.address}
                sx={{
                  display: "flex",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  columnGap: 2,
                  py: 0.5,
                  color: "text.secondary",
                }}
              >
                <Typography variant="body2" color="inherit">
                  {pool.label === "user address" ? "Your wallet" : pool.label}
                </Typography>
                <Typography
                  component="div"
                  variant="body2"
                  color="inherit"
                  sx={{ ml: "auto", textAlign: "right", whiteSpace: "nowrap" }}
                >
                  {pool.percentage >= 0.05 && (
                    <PiconeroAmount amount={pool.percentage * receive} />
                  )}{" "}
                  ({pool.percentage * 100}%)
                </Typography>
              </Box>
            ))}
          </Box>
        )}
      </Box>

      <Box
        data-testid="lock-bitcoin-notes"
        sx={{
          p: 2,
          borderRadius: 3,
          bgcolor: "action.hover",
          display: "flex",
          flexDirection: "column",
          gap: 1.5,
        }}
      >
        {hasDeposit ? (
          <>
            <NoteRow
              icon={<ShieldOutlined fontSize="small" />}
              title={`Refund of ${shares.refund}% if the swap fails`}
            >
              Cryptography makes sure that you get this refund.
            </NoteRow>
            <NoteRow
              icon={<SavingsOutlined fontSize="small" />}
              title={`${shares.deposit}% anti-spam deposit`}
            >
              <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
                <li>It is always released when the swap is successful.</li>
                <li>You almost always get it back with your refund.</li>
                <li>
                  In rare cases of suspected spam, it is not released. It never
                  goes to the maker.
                </li>
                <li>
                  <Link
                    href="https://docs.eigenwallet.org/advanced/anti_spam_deposit"
                    target="_blank"
                    color="inherit"
                  >
                    Read more in the documentation
                  </Link>
                </li>
              </Box>
            </NoteRow>
          </>
        ) : (
          <NoteRow
            icon={<ShieldOutlined fontSize="small" />}
            title="Full refund if the swap fails"
          />
        )}
        <NoteRow
          icon={<ScheduleOutlined fontSize="small" />}
          title="The swap takes 30 to 60 minutes"
        >
          Keep Firefox running until the swap is complete. You can close the
          wallet tab and the website.
        </NoteRow>
      </Box>

      <Box
        ref={actionsRef}
        sx={{
          ...swapFlowActionsSx,
          "& > span": { display: "flex" },
          "& > span:first-of-type": { flex: 1 },
          "& > span:last-of-type": { flex: 2 },
          "& .MuiButton-root": { ...swapFlowActionSx, width: "100%" },
        }}
      >
        {usesExtension ? (
          <Button
            variant="contained"
            data-testid="accept-offer-in-extension"
            onClick={openExtensionWallet}
            sx={{
              bgcolor: "#fff",
              color: "#161616",
              "&:hover": { bgcolor: "#eee" },
            }}
          >
            Accept offer in extension
          </Button>
        ) : (
          <>
            <PromiseInvokeButton
              data-testid="lock-bitcoin-deny"
              variant="outlined"
              onInvoke={() =>
                resolveLockBitcoinApproval(request.request_id, false)
              }
              contextRequirement={false}
              displayErrorSnackbar
            >
              Cancel
            </PromiseInvokeButton>
            <PromiseInvokeButton
              data-testid="lock-bitcoin-confirm"
              variant="contained"
              disabled={!reviewed}
              onInvoke={() => {
                if (!reviewed || !approvalIsFocused()) {
                  throw new Error(
                    "Review the offer in the focused wallet tab before approving.",
                  );
                }
                return resolveLockBitcoinApproval(request.request_id, true);
              }}
              contextRequirement={false}
              displayErrorSnackbar
              endIcon={<CheckIcon />}
            >
              Start swap
            </PromiseInvokeButton>
          </>
        )}
      </Box>
    </Box>
  );
}

function refundShares(lockSats: number, amnestySats: number) {
  const refundHundredths = Number(
    (BigInt(lockSats - amnestySats) * 10_000n) / BigInt(lockSats),
  );
  return {
    refund: refundHundredths / 100,
    deposit: (10_000 - refundHundredths) / 100,
  };
}

function ReceiptRow({
  label,
  strong = false,
  children,
}: {
  label: string;
  strong?: boolean;
  children: ReactNode;
}) {
  return (
    <Box
      sx={{
        display: "flex",
        alignItems: "baseline",
        justifyContent: "space-between",
        gap: 2,
        fontWeight: strong ? 700 : 400,
      }}
    >
      <Typography
        component="dt"
        variant="body1"
        fontWeight="inherit"
        color={strong ? "text.primary" : "text.secondary"}
      >
        {label}
      </Typography>
      <Typography
        component="dd"
        variant="body1"
        fontWeight="inherit"
        sx={{
          m: 0,
          textAlign: "right",
          whiteSpace: "nowrap",
          fontVariantNumeric: "tabular-nums",
        }}
      >
        {children}
      </Typography>
    </Box>
  );
}

function NoteRow({
  icon,
  title,
  children,
}: {
  icon: ReactNode;
  title: string;
  children?: ReactNode;
}) {
  return (
    <Box
      sx={{
        display: "grid",
        gridTemplateColumns: "24px minmax(0, 1fr)",
        columnGap: 1.5,
      }}
    >
      <Box sx={{ pt: 0.25, display: "flex" }}>{icon}</Box>
      <Box>
        <Typography variant="body2" fontWeight={700}>
          {title}
        </Typography>
        {children != null && (
          <Typography component="div" variant="body2" color="text.secondary">
            {children}
          </Typography>
        )}
      </Box>
    </Box>
  );
}
