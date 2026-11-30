import ActionButton from "@/shared/ui/ActionButton";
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
  Button,
  Divider,
  Link,
  Typography,
} from "@mui/material";
import {
  lockBitcoinApprovalTerms,
  MoneroIcon,
  PiconeroAmount,
  resolveLockBitcoinApproval,
  SatsAmount,
} from "gui-shared/components";
import type {
  PendingLockBitcoinApprovalRequest,
  SwapStartContext,
} from "gui-shared/models";
import type { ReactNode } from "react";
import { useBrowserSelector } from "@/state/store";
import { selectWebsiteReview } from "@/state/websitesSlice";
import { usesExtension, openExtensionWallet } from "@/engine-client/extensionTransport";
import SwapStepFrame, { SwapStepBox } from "./SwapStepFrame";
import GroupedAddress from "@/shared/ui/GroupedAddress";
import WebsiteOrigin from "@/extension/website-control/WebsiteOrigin";
import { useCountdown } from "@/shared/lib/useNow";

export default function LockBitcoinApprovalReceipt({
  request,
  context,
  embedded = false,
}: {
  request: PendingLockBitcoinApprovalRequest;
  context?: SwapStartContext;
  embedded?: boolean;
}) {
  const expiration =
    request.request_status.state === "Pending"
      ? parseOfferExpiration(request.request_status.content.expiration_ts)
      : null;
  const covered = useBrowserSelector(
    (state) => selectWebsiteReview(state) !== null,
  );
  const reviewed = useFocusedApproval(request.request_id, !covered);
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

  return (
    <SwapStepFrame
      testId="lock-bitcoin-receipt"
      step={3}
      title="Swap offer"
      logsSwapId={details.swap_id}
      embedded={embedded}
      status={
        expiration?.type === "invalid" ? undefined : expiration?.type ===
          "valid" ? (
          <OfferCountdown deadlineMs={expiration.seconds * 1_000} />
        ) : (
          <OfferEndsIn secondsLeft={0} />
        )
      }
      onClose={
        usesExtension
          ? undefined
          : () => {
              resolveLockBitcoinApproval(request.request_id, false).catch(
                (error: unknown) => {
                  console.error("Could not decline the offer", error);
                },
              );
            }
      }
      footer={
        usesExtension ? (
          <Button
            variant="contained"
            data-testid="accept-offer-in-extension"
            onClick={openExtensionWallet}
          >
            Accept offer in extension
          </Button>
        ) : (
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
              displayErrorSnackbar
              endIcon={<CheckIcon />}
            >
              Start swap
            </ActionButton>
          </>
        )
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

      {!usesExtension && (
        <>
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
              <Divider />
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
            </Box>
          </SwapStepBox>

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
                    {pools.length > 1 && ` (${pool.percentage * 100}%)`}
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

            {pools.length > 0 && <Divider />}

            <Box>
              <Typography variant="body2" fontWeight={700}>
                You receive
              </Typography>
              <Box
                sx={{
                  mt: 0.5,
                  display: "flex",
                  alignItems: "center",
                  gap: 1,
                  fontSize: "1.5rem",
                  fontWeight: 700,
                  letterSpacing: "-0.02em",
                  lineHeight: 1.3,
                  overflowWrap: "anywhere",
                }}
              >
                <MoneroIcon sx={{ fontSize: "0.9em", color: "primary.main" }} />
                <span data-testid="lock-bitcoin-receive">
                  <PiconeroAmount
                    amount={(mainPool?.percentage ?? 1) * receive}
                  />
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
                        {pool.label === "user address"
                          ? "Your wallet"
                          : pool.label}
                      </Typography>
                      <Typography
                        component="div"
                        variant="body2"
                        color="inherit"
                        sx={{
                          ml: "auto",
                          textAlign: "right",
                          whiteSpace: "nowrap",
                        }}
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
          </SwapStepBox>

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
                      In rare cases of suspected spam, it is not released. It
                      never goes to the maker.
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
        </>
      )}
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

function OfferCountdown({ deadlineMs }: { deadlineMs: number }) {
  return <OfferEndsIn secondsLeft={useCountdown(deadlineMs)} />;
}

function OfferEndsIn({ secondsLeft }: { secondsLeft: number }) {
  return (
    <span role="timer" data-testid="lock-bitcoin-expiry">
      Offer ends in {secondsLeft} s
    </span>
  );
}
