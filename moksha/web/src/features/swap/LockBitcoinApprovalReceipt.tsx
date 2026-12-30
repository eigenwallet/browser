import ActionButton from "@/shared/ui/ActionButton";
import { BROWSER_NAME } from "@/shared/lib/browserName";
import { parseOfferExpiration, refundShares } from "gui-shared/utils";
import useFocusedApproval, { approvalIsFocused } from "@/shared/lib/useFocusedApproval";
import CheckIcon from "@mui/icons-material/Check";
import SavingsOutlined from "@mui/icons-material/SavingsOutlined";
import ScheduleOutlined from "@mui/icons-material/ScheduleOutlined";
import ShieldOutlined from "@mui/icons-material/ShieldOutlined";
import {
  Alert,
  AlertTitle,
  Box,
  Divider,
  Link,
  Typography,
} from "@mui/material";
import {
  GroupedAddress,
  lockBitcoinApprovalTerms,
  PiconeroAmount,
  resolveLockBitcoinApproval,
  SatsAmount,
} from "gui-shared/components";
import type {
  PendingLockBitcoinApprovalRequest,
  SwapStartContext,
} from "gui-shared/models";
import type { ReactNode } from "react";
import SwapStepFrame, { SwapStepBox } from "./SwapStepFrame";
import { useBrowserSelector } from "@/state/store";
import { selectAdviseAgainstStartingSwaps } from "@/state/devAlertsSlice";
import WebsiteOrigin from "@/extension/website-control/WebsiteOrigin";
import { useCountdown } from "@/shared/lib/useNow";

const poolPercent = (share: number) => Number((share * 100).toFixed(2));

export default function LockBitcoinApprovalReceipt({
  request,
  context,
}: {
  request: PendingLockBitcoinApprovalRequest;
  context?: SwapStartContext;
}) {
  const expiration =
    request.request_status.state === "Pending"
      ? parseOfferExpiration(request.request_status.content.expiration_ts)
      : null;
  const deadlineMs = expiration?.type === "valid" ? expiration.seconds * 1_000 : 0;
  const secondsLeft = useCountdown(deadlineMs);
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

  const adviseAgainst = useBrowserSelector(selectAdviseAgainstStartingSwaps);

  return (
    <SwapStepFrame
      testId="lock-bitcoin-receipt"
      step={3}
      title="Swap offer"
      logsSwapId={details.swap_id}
      status={
        expiration?.type === "invalid" ? undefined : (
          <OfferEndsIn secondsLeft={secondsLeft} />
        )
      }
      onClose={() => {
        resolveLockBitcoinApproval(request.request_id, false).catch(
          (error: unknown) => {
            console.error("Could not decline the offer", error);
          },
        );
      }}
      summary={
        <Box
          component="dl"
          sx={{
            m: 0,
            "@container (max-width: 300px)": {
              "& dt, & dd": { fontSize: "0.8125rem", lineHeight: 1.25 },
            },
          }}
        >
          <ReceiptRow label="You send" strong>
            <span data-testid="lock-bitcoin-total">
              <SatsAmount
                amount={
                  details.btc_lock_amount +
                  details.btc_network_fee +
                  (details.btc_apollo_fee ?? 0)
                }
              />
            </span>
          </ReceiptRow>
          <ReceiptRow label="You receive" strong>
            <span data-testid="lock-bitcoin-receive">
              <PiconeroAmount amount={(mainPool?.percentage ?? 1) * receive} />
            </span>
          </ReceiptRow>
        </Box>
      }
      footer={
        <>
          <ActionButton
            data-testid="lock-bitcoin-deny"
            variant="outlined"
            color="inherit"
            onInvoke={() =>
              resolveLockBitcoinApproval(request.request_id, false)
            }
            displayErrorSnackbar
          >
            Cancel
          </ActionButton>
          <ActionButton
            data-testid="lock-bitcoin-confirm"
            variant={adviseAgainst ? "outlined" : "contained"}
            color={adviseAgainst ? "inherit" : undefined}
            disabled={!reviewed || secondsLeft === 0}
            onInvoke={() => {
              if (!reviewed || !approvalIsFocused()) {
                throw new Error(
                  "Review the offer in the focused wallet tab before approving.",
                );
              }
              if (Date.now() >= deadlineMs) throw new Error("The offer expired");
              return resolveLockBitcoinApproval(request.request_id, true);
            }}
            displayErrorSnackbar
            endIcon={<CheckIcon />}
          >
            {adviseAgainst ? "Start swap anyway" : "Start swap"}
          </ActionButton>
        </>
      }
    >
      {expiration?.type === "invalid" && (
        <Alert severity="error">
          <AlertTitle>The offer end time is not valid</AlertTitle>
          {expiration.error}
        </Alert>
      )}

      {context?.website_origin !== undefined && (
        <WebsiteOrigin
          origin={context.website_origin}
          testId="lock-bitcoin-origin"
        />
      )}

      <SwapStepBox>
        <Box
          component="dl"
          sx={{ m: 0, display: "flex", flexDirection: "column", gap: 1 }}
        >
          <ReceiptRow label="Swap amount">
            <SatsAmount amount={details.btc_lock_amount} />
          </ReceiptRow>
          <ReceiptRow label="Network fee">
            <SatsAmount amount={details.btc_network_fee} />
          </ReceiptRow>
          {details.btc_apollo_fee != null && (
            <ReceiptRow label="On-chain backup fee">
              <span data-testid="lock-bitcoin-apollo-fee">
                <SatsAmount amount={details.btc_apollo_fee} />
              </span>
            </ReceiptRow>
          )}
        </Box>
      </SwapStepBox>

      {(pools.length > 0 || context?.bitcoin_refund_address !== undefined) && (
        <SwapStepBox action>
          {pools.length > 0 && (
            <Box sx={{ overflowWrap: "anywhere" }}>
              <Typography variant="body2" fontWeight={700} sx={{ mb: 0.5 }}>
                Monero receiving addresses
              </Typography>
              {pools.map((pool) => (
                <Typography
                  key={pool.address}
                  variant="body2"
                  sx={{ fontFamily: "monospace" }}
                >
                  <GroupedAddress address={pool.address} />
                  {pools.length > 1 && ` (${poolPercent(pool.percentage)}%)`}
                </Typography>
              ))}
            </Box>
          )}

          {context?.bitcoin_refund_address !== undefined && (
            <Box sx={{ overflowWrap: "anywhere" }}>
              <Typography variant="body2" fontWeight={700} sx={{ mb: 0.5 }}>
                Bitcoin refund address
              </Typography>
              <Typography
                variant="body2"
                data-testid="lock-bitcoin-refund-address"
                sx={{ fontFamily: "monospace" }}
              >
                <GroupedAddress address={context.bitcoin_refund_address} />
              </Typography>
            </Box>
          )}

          {otherPools.length > 0 && (
            <>
              <Divider />
              <Box component="ul" sx={{ listStyle: "none", m: 0, p: 0 }}>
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
                      sx={{ ml: "auto", textAlign: "right" }}
                    >
                      {pool.percentage >= 0.05 && (
                        <PiconeroAmount amount={pool.percentage * receive} />
                      )}{" "}
                      ({poolPercent(pool.percentage)}%)
                    </Typography>
                  </Box>
                ))}
              </Box>
            </>
          )}
        </SwapStepBox>
      )}

      <Box
        data-testid="lock-bitcoin-notes"
        sx={{
          flex: "none",
          p: 1.75,
          borderRadius: 2.5,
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
          Keep {BROWSER_NAME} running until the swap is complete. You can close
          the wallet tab and the website.
        </NoteRow>
      </Box>
    </SwapStepFrame>
  );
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
        flexWrap: "wrap",
        columnGap: 2,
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
          ml: "auto",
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

function OfferEndsIn({ secondsLeft }: { secondsLeft: number }) {
  return (
    <span role="timer" data-testid="lock-bitcoin-expiry">
      Offer ends in {secondsLeft} s
    </span>
  );
}
