import ArrowForwardRoundedIcon from "@mui/icons-material/ArrowForwardRounded";
import { Box, Link, Typography, useTheme } from "@mui/material";
import {
  BitcoinIcon,
  MoneroIcon,
  PiconeroAmount,
  SatsAmount,
} from "gui-shared/components";
import type { WalletTransactionSwap } from "gui-shared/models";
import { getMoneroTxExplorerUrl } from "gui-shared/utils";
import { useRef, type ReactNode, type Ref } from "react";
import type { SwapAmounts } from "@/state/swapsSlice";
import { formatFinishedAt } from "@/shared/lib/formatTime";
import { playSwapCompleteRing } from "./swapCompleteRing";
import { useFirstLook } from "@/shared/lib/useFirstLook";

const TESTNET = import.meta.env.VITE_NETWORK !== "mainnet";
const MONERO_ORANGE = "#ff6600";
const BITCOIN_ORANGE = "#f7931a";
const RING_CANVAS_PX = 280;

export function formatSwapDuration(
  startedAtMicros: number,
  finishedAtMicros: number,
): string {
  const minutes = Math.round((finishedAtMicros - startedAtMicros) / 60e6);
  if (minutes < 0) {
    throw new Error(
      `The swap finished at ${finishedAtMicros} before it started at ${startedAtMicros}`,
    );
  }
  if (minutes < 1) return "Under a minute";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

export default function SwapCompletePane({
  swapId,
  amounts,
  stored,
  redeemTxid,
}: {
  swapId: string;
  amounts: SwapAmounts;
  stored: WalletTransactionSwap | null;
  redeemTxid: string | null;
}) {
  const theme = useTheme();
  const root = useRef<HTMLDivElement>(null);
  const coin = useRef<HTMLSpanElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const check = useRef<SVGSVGElement>(null);
  const grey = theme.palette.text.secondary;
  useFirstLook(root, () => {
    if (!coin.current || !canvas.current || !check.current) return;
    playSwapCompleteRing({
      coin: coin.current,
      canvas: canvas.current,
      check: check.current,
      orange: MONERO_ORANGE,
      grey,
    });
  });

  const finishedAt = stored?.finished_at_micros;
  const startedAt = stored?.states.at(0)?.entered_at_micros;

  return (
    <Box
      ref={root}
      data-testid={`swap-complete-${swapId}`}
      sx={{ display: "flex", flexDirection: "column", gap: 1.75 }}
    >
      <Box
        sx={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          textAlign: "center",
        }}
      >
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            gap: 1.25,
            mb: 1,
            color: "text.secondary",
          }}
        >
          <Coin inset="12%">
            <BitcoinIcon
              sx={{ fontSize: 48, color: BITCOIN_ORANGE, m: -0.5 }}
            />
          </Coin>
          <ArrowForwardRoundedIcon sx={{ fontSize: 22 }} />
          <Box sx={{ position: "relative", display: "flex" }}>
            <Coin inset="2%" ref={coin}>
              <MoneroIcon sx={{ fontSize: 40, color: MONERO_ORANGE }} />
            </Coin>
            <Box
              component="canvas"
              ref={canvas}
              aria-hidden
              sx={{
                position: "absolute",
                left: "50%",
                top: "50%",
                width: RING_CANVAS_PX,
                height: RING_CANVAS_PX,
                transform: "translate(-50%, -50%)",
                pointerEvents: "none",
                zIndex: 1,
              }}
            />
          </Box>
        </Box>
        <Typography
          component="div"
          sx={{ fontSize: "1.125rem", fontWeight: 500 }}
        >
          Traded{" "}
          <Box component="b" sx={{ fontWeight: 700 }}>
            <SatsAmount amount={amounts.btc_amount} />
          </Box>{" "}
          for Monero
        </Typography>
        {finishedAt !== undefined && (
          <Typography variant="body2" color="text.secondary">
            {formatFinishedAt(finishedAt)}
          </Typography>
        )}
      </Box>
      <Box component="dl" sx={{ m: 0 }}>
        <Row label="Status">
          <Box
            component="span"
            sx={{
              display: "inline-flex",
              alignItems: "center",
              gap: 0.75,
              color: "success.main",
            }}
          >
            <StatusCheck ref={check} />
            Complete
          </Box>
        </Row>
        <Row label="Received">
          <PiconeroAmount
            amount={amounts.xmr_amount}
            amountStyles={{
              fontSize: "1.25rem",
              fontWeight: 700,
              letterSpacing: "-0.03em",
            }}
            labelStyles={{ color: "text.secondary", fontWeight: 500 }}
          />
        </Row>
        {finishedAt !== undefined && startedAt !== undefined && (
          <Row label="Took">{formatSwapDuration(startedAt, finishedAt)}</Row>
        )}
        {redeemTxid !== null && (
          <Row label="Redeem transaction">
            <Box component="span" sx={{ fontFamily: "monospace" }}>
              {redeemTxid.slice(0, 4)}…{redeemTxid.slice(-4)}
            </Box>
            {" · "}
            <Link
              href={getMoneroTxExplorerUrl(redeemTxid, TESTNET)}
              target="_blank"
              rel="noreferrer"
              color="text.secondary"
            >
              Explorer
            </Link>
          </Row>
        )}
      </Box>
    </Box>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Box
      sx={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 2,
        py: 1.25,
        borderTop: 1,
        borderColor: "divider",
        "&:first-of-type": { borderTop: 0 },
      }}
    >
      <Typography component="dt" color="text.secondary" noWrap>
        {label}
      </Typography>
      <Typography
        component="dd"
        sx={{ m: 0, whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}
      >
        {children}
      </Typography>
    </Box>
  );
}

function Coin({
  inset,
  ref,
  children,
}: {
  inset: string;
  ref?: Ref<HTMLSpanElement>;
  children: ReactNode;
}) {
  return (
    <Box
      component="span"
      ref={ref}
      sx={{
        position: "relative",
        display: "inline-flex",
        "&::before": {
          content: '""',
          position: "absolute",
          inset,
          borderRadius: "50%",
          bgcolor: "#fff",
        },
        "& svg": { position: "relative" },
      }}
    >
      {children}
    </Box>
  );
}

function StatusCheck({ ref }: { ref: Ref<SVGSVGElement> }) {
  const theme = useTheme();
  return (
    <svg ref={ref} viewBox="0 0 20 20" width={18} height={18} aria-hidden>
      <circle cx={10} cy={10} r={10} fill="currentColor" />
      <path
        d="M5.5 10.5l3 3l6-6"
        fill="none"
        stroke={theme.palette.success.contrastText}
        strokeWidth={2.2}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeDasharray={15}
      />
    </svg>
  );
}
