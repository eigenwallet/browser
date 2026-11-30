import ActionButton from "@/shared/ui/ActionButton";
import { walletName } from "./walletNames";
import InfoOutlinedIcon from "@mui/icons-material/InfoOutlined";
import SyncIcon from "@mui/icons-material/Sync";
import DownloadOutlined from "@mui/icons-material/DownloadOutlined";
import KeyOutlined from "@mui/icons-material/KeyOutlined";
import MonitorHeartOutlined from "@mui/icons-material/MonitorHeartOutlined";
import AddIcon from "@mui/icons-material/Add";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import HelpOutlineIcon from "@mui/icons-material/HelpOutline";
import {
  Box,
  Button,
  CircularProgress,
  Tooltip,
  Typography,
} from "@mui/material";
import { useState } from "react";
import { useSnackbar } from "notistack";
import {
  ActionableMonospaceTextBox,
  SatsAmount,
} from "gui-shared/components";
import { loadOlderPastSwaps, refreshWalletTransactions } from "@/engine-client/engine";
import { PastSwapHistory } from "@/features/past-swaps/pastSwapViews";
import { WalletActivity } from "./WalletActivity";
import SectionHeading from "@/shared/ui/SectionHeading";
import { useBrowserSelector } from "@/state/store";
import { selectEngineQuery } from "@/state/engineQueriesSlice";
import { selectSyncSummary } from "@/state/walletSyncSlice";
import { EngineState } from "@/engine-client/useEngine";
import { walletIsSyncing } from "./walletOperationViews";
import { downloadWalletBackup } from "@/extension/backup/walletBackup";
import { usesExtension } from "@/engine-client/extensionTransport";
import { Empty, EngineButton } from "@/shared/ui/takerCommonViews";
import { WalletRecoveryView } from "./walletRecoveryViews";
import {
  selectBitcoinStatus,
  selectLastKnownBalance,
} from "@/state/walletSlice";
import {
  selectPastSwaps,
  selectWalletTransactions,
} from "@/state/historySlice";
import { BUILD_NETWORK } from "@/shared/lib/buildNetwork";

const FAUCET_URL = "https://testnet-services.invalid/faucet";

type WalletPageView = "overview" | "recovery";

export function WalletPage({ engine }: { engine: EngineState }) {
  const chainHeight = useBrowserSelector(
    (state) => selectBitcoinStatus(state)?.chain_height,
  );
  const [view, setView] = useState<WalletPageView>("overview");
  const walletSyncing = walletIsSyncing(
    engine.wallet != null,
    engine.activeWalletOperation,
  );

  if (view === "recovery") {
    return (
      <WalletRecoveryView engine={engine} onDone={() => setView("overview")} />
    );
  }

  const fullScan = (
    <EngineButton
      engine={engine}
      testId="wallet-sync"
      variant="text"
      disabled={engine.wallet == null}
      loading={walletSyncing}
      sx={{ minWidth: 0, px: 1, mr: -1, color: "text.primary" }}
      command={() => ({ cmd: "full_scan_wallet" })}
    >
      {walletSyncing ? "Scanning…" : "Full scan"}
    </EngineButton>
  );
  const fastSync = (
    <EngineButton
      engine={engine}
      testId="wallet-fast-sync"
      variant="text"
      disabled={engine.wallet == null}
      loading={walletSyncing}
      startIcon={<SyncIcon />}
      sx={{
        minWidth: 0,
        px: 1,
        ml: -1,
        color: "text.secondary",
        fontWeight: 400,
        "& .MuiButton-startIcon": { ml: 0 },
      }}
      command={() => ({ cmd: "sync_wallet" })}
    >
      {chainHeight == null ? "Sync" : `Chain height: ${chainHeight}`}
    </EngineButton>
  );
  const secrets = (
    <>
      <Button
        variant="text"
        disabled={engine.wallet == null}
        onClick={() => setView("recovery")}
        data-testid="wallet-recovery-open"
        startIcon={<SecretChip icon={<KeyOutlined fontSize="small" />} />}
        endIcon={<ChevronRightIcon />}
        sx={SECRET_ROW_SX}
      >
        <SecretRowText
          title="View recovery phrase"
          detail="BIP39 recovery phrase of your Bitcoin wallet"
        />
      </Button>
      <ActionButton
        variant="text"
        disabled={engine.wallet == null}
        onInvoke={async () => {
          if (engine.wallet == null) throw new Error("Open a wallet first");
          await downloadWalletBackup(BUILD_NETWORK, engine.wallet.fingerprint);
        }}
        startIcon={<SecretChip icon={<DownloadOutlined fontSize="small" />} />}
        endIcon={<ChevronRightIcon />}
        data-testid="wallet-backup-download"
        sx={SECRET_ROW_SX}
      >
        <SecretRowText
          title="Download backup file"
          detail="Unencrypted .zip file with your recovery phrase and swap data. Keep it as safe as the recovery phrase."
        />
      </ActionButton>
    </>
  );

  return (
    <Box sx={WALLET_LAYOUT_SX}>
      <Box data-testid="wallet-pane" sx={{ display: "contents" }}>
        <WalletPane
          engine={engine}
          fullScan={fullScan}
          fastSync={fastSync}
          secrets={secrets}
        />
      </Box>
      <Box
        sx={{
          gridArea: "history",
          minWidth: 0,
          display: "flex",
          flexDirection: "column",
          gap: { xs: 3, md: 4 },
        }}
      >
        <WalletActivityPane engine={engine} />
        <PastSwaps engine={engine} />
      </Box>
    </Box>
  );
}

const WALLET_LAYOUT_SX = {
  width: "100%",
  display: "grid",
  alignItems: "stretch",
  gap: { xs: 2, md: 3 },
  gridTemplateColumns: {
    xs: "minmax(0, 1fr)",
    md: "minmax(0, 3fr) minmax(0, 2fr)",
  },
  gridTemplateAreas: {
    xs: '"balance" "receive" "secrets" "history"',
    md: '"balance secrets" "receive secrets" "history history"',
  },
} as const;

const SECRET_ROW_SX = {
  width: "100%",
  justifyContent: "flex-start",
  gap: 1.5,
  px: 2,
  py: 1.5,
  borderRadius: 0,
  color: "text.primary",
  textAlign: "left",
  "& .MuiButton-startIcon": { m: 0 },
  "& .MuiButton-endIcon": { ml: "auto", color: "text.secondary" },
  "&.Mui-disabled": { opacity: 0.55 },
} as const;

function SecretChip({ icon }: { icon: React.ReactNode }) {
  return (
    <Box
      component="span"
      aria-hidden
      sx={(theme) => ({
        width: 40,
        height: 40,
        flexShrink: 0,
        display: "grid",
        placeItems: "center",
        borderRadius: "50%",
        color: theme.palette.mode === "dark" ? "#ffc043" : "#8a5a00",
        bgcolor:
          theme.palette.mode === "dark"
            ? "rgba(255, 192, 67, 0.14)"
            : "#fff4dc",
      })}
    >
      {icon}
    </Box>
  );
}

function DiagnosticsChip() {
  return (
    <Box
      component="span"
      aria-hidden
      sx={{
        width: 40,
        height: 40,
        flexShrink: 0,
        display: "grid",
        placeItems: "center",
        borderRadius: "50%",
        color: "text.primary",
        bgcolor: "action.selected",
      }}
    >
      <MonitorHeartOutlined fontSize="small" />
    </Box>
  );
}

function SecretRowText({ title, detail }: { title: string; detail: string }) {
  return (
    <Box
      component="span"
      sx={{ display: "flex", alignItems: "center", gap: 0.75, minWidth: 0 }}
    >
      <Typography component="span" fontWeight={700}>
        {title}
      </Typography>
      <Tooltip title={detail}>
        <HelpOutlineIcon
          aria-label={detail}
          fontSize="small"
          sx={{ color: "text.secondary" }}
        />
      </Tooltip>
    </Box>
  );
}

function PastSwaps({ engine }: { engine: EngineState }) {
  const swaps = useBrowserSelector(selectPastSwaps);
  const status = useBrowserSelector((state) =>
    selectEngineQuery(state, "pastSwaps"),
  );
  const syncing = useBrowserSelector((state) => {
    const summary = selectSyncSummary(state);
    return (
      summary?.type === "Configured" &&
      summary.content.rows.some((row) => row.local.type === "Downloading")
    );
  });

  if (engine.wallet == null) {
    return null;
  }

  return (
    <PastSwapHistory
      swaps={swaps}
      status={status}
      onRetry={loadOlderPastSwaps}
      engineDied={engine.lifecycle.phase === "dead"}
      syncing={syncing}
    />
  );
}

function WalletActivityPane({ engine }: { engine: EngineState }) {
  const transactions = useBrowserSelector(selectWalletTransactions);
  const status = useBrowserSelector((state) =>
    selectEngineQuery(state, "walletTransactions"),
  );

  if (engine.wallet == null) {
    return null;
  }

  return (
    <WalletActivity
      transactions={transactions}
      status={status}
      onRetry={refreshWalletTransactions}
      engineDied={engine.lifecycle.phase === "dead"}
    />
  );
}

export function GetBitcoinButton({ engine }: { engine: EngineState }) {
  const [pending, setPending] = useState(false);
  const { enqueueSnackbar } = useSnackbar();

  const address = engine.wallet?.address;

  async function askFaucet(walletAddress: string) {
    setPending(true);

    try {
      const response = await fetch(FAUCET_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: walletAddress }),
      });
      const body = (await response.json()) as {
        txid?: string;
        error?: string;
      };

      if (body.txid != null) {
        enqueueSnackbar(`Faucet sent coins: ${body.txid}`, {
          variant: "success",
        });
      } else {
        enqueueSnackbar(`Faucet said no: ${body.error ?? response.status}`, {
          variant: "error",
        });
      }
    } catch (error: unknown) {
      enqueueSnackbar(`Faucet request failed: ${String(error)}`, {
        variant: "error",
      });
    } finally {
      setPending(false);
    }
  }

  return (
    <Button
      variant="text"
      disabled={pending || address == null}
      onClick={() => {
        if (address != null) {
          void askFaucet(address);
        }
      }}
      data-testid="get-bitcoin"
      startIcon={<AddIcon />}
      endIcon={pending ? <CircularProgress size={18} color="inherit" /> : null}
      sx={{
        borderRadius: 999,
        px: 2,
        bgcolor: "background.paper",
        border: 1,
        borderColor: "divider",
        color: "text.primary",
        fontWeight: 700,
        "&:hover": { bgcolor: "action.hover" },
      }}
    >
      Get test Bitcoin
    </Button>
  );
}

function WalletPane({
  engine,
  fullScan,
  fastSync,
  secrets,
}: {
  engine: EngineState;
  fullScan: React.ReactNode;
  fastSync: React.ReactNode;
  secrets: React.ReactNode;
}) {
  const secretsList = (
    <Box sx={{ gridArea: "secrets", minWidth: 0, alignSelf: "start" }}>
      <Box sx={{ display: { xs: "block", md: "none" }, mb: 1 }}>
        <SectionHeading>Backup and recovery</SectionHeading>
      </Box>
      <Box
        sx={{
          borderRadius: 4,
          border: 1,
          borderColor: "divider",
          overflow: "hidden",
          display: "flex",
          flexDirection: "column",
          "& > span": { display: "flex" },
          "& > * + *": { borderTop: 1, borderColor: "divider" },
        }}
      >
        {secrets}
        {!usesExtension && (
          <Button
            variant="text"
            href="#diagnostics"
            data-testid="wallet-diagnostics-open"
            startIcon={<DiagnosticsChip />}
            endIcon={<ChevronRightIcon />}
            sx={{
              ...SECRET_ROW_SX,
              borderTop: 1,
              borderColor: "divider",
            }}
          >
            <Typography component="span" fontWeight={700}>
              Diagnostics
            </Typography>
          </Button>
        )}
      </Box>
    </Box>
  );

  if (engine.wallet == null) {
    return (
      <>
        <Box sx={{ gridArea: "balance" }}>
          <Empty>no wallet yet</Empty>
        </Box>
        {secretsList}
      </>
    );
  }

  return (
    <>
      <Box sx={{ gridArea: "balance", minWidth: 0, display: "grid", gap: 2 }}>
        <WalletBalanceCard
          engine={engine}
          name={walletName(engine.wallet.fingerprint)}
          fullScan={fullScan}
          fastSync={fastSync}
        />
      </Box>
      <Box sx={{ gridArea: "receive", minWidth: 0 }}>
        <WalletAddressCard address={engine.wallet.address} />
      </Box>
      {secretsList}
    </>
  );
}

function WalletAddressCard({ address }: { address: string }) {
  return <ActionableMonospaceTextBox content={address} />;
}

export function BitcoinBalance({
  engine,
  variant,
  spinnerAfter = false,
}: {
  engine: EngineState;
  variant: "inherit" | "h5";
  spinnerAfter?: boolean;
}) {
  const bitcoin = useBrowserSelector(selectBitcoinStatus);
  const lastKnown = useBrowserSelector(selectLastKnownBalance);
  const reloading =
    bitcoin == null ||
    walletIsSyncing(engine.wallet != null, engine.activeWalletOperation);
  const sats =
    bitcoin != null
      ? bitcoin.confirmed_sats + bitcoin.pending_sats
      : lastKnown != null && lastKnown.address === engine.wallet?.address
        ? lastKnown.sats
        : null;

  return (
    <Typography
      component="span"
      variant={variant}
      data-testid="bitcoin-balance"
      sx={{
        display: "inline-flex",
        alignItems: "center",
        gap: 1,
        color: reloading ? "text.disabled" : undefined,
      }}
    >
      {reloading && !spinnerAfter && (
        <CircularProgress size="0.8em" color="inherit" />
      )}
      {sats == null ? "—" : <SatsAmount amount={sats} />}
      {reloading && spinnerAfter && (
        <CircularProgress size="0.6em" color="inherit" />
      )}
    </Typography>
  );
}

function WalletBalanceCard({
  engine,
  name,
  fullScan,
  fastSync,
}: {
  engine: EngineState;
  name: string;
  fullScan: React.ReactNode;
  fastSync: React.ReactNode;
}) {
  const bitcoin = useBrowserSelector(selectBitcoinStatus);
  const gutter = { xs: 2.5, sm: 3 };
  return (
    <Box
      sx={{
        height: "100%",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        borderRadius: 4,
        border: 1,
        borderColor: "divider",
        bgcolor: "background.paper",
      }}
    >
      <Box sx={{ flex: 1, p: gutter }}>
        <Box
          sx={{
            display: "flex",
            alignItems: "baseline",
            justifyContent: "space-between",
            gap: 2,
          }}
        >
          <Typography variant="body2" fontWeight={500} color="text.secondary">
            Bitcoin balance
          </Typography>
          <Typography
            variant="body2"
            color="text.secondary"
            data-testid="wallet-name"
          >
            {name}
          </Typography>
        </Box>
        <Typography
          component="div"
          sx={{
            mt: 1,
            fontSize: { xs: "2.25rem", sm: "2.75rem" },
            fontWeight: 700,
            letterSpacing: "-0.03em",
            lineHeight: 1.1,
            fontVariantNumeric: "tabular-nums",
            overflowWrap: "anywhere",
          }}
        >
          <BitcoinBalance engine={engine} variant="inherit" spinnerAfter />
        </Typography>
        {bitcoin != null && bitcoin.pending_sats > 0 && (
          <Box sx={{ mt: 1 }}>
            <BalanceStatus icon={<InfoOutlinedIcon fontSize="small" />}>
              <span data-testid="wallet-balance-unconfirmed">
                <SatsAmount amount={bitcoin.pending_sats} /> of it is
                unconfirmed
              </span>
            </BalanceStatus>
          </Box>
        )}
      </Box>
      <Box
        sx={{
          px: gutter,
          py: 1,
          borderTop: 1,
          borderColor: "divider",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          columnGap: 1,
        }}
      >
        {fastSync}
        {fullScan}
      </Box>
    </Box>
  );
}

function BalanceStatus({
  icon,
  children,
}: {
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <Box
      sx={{
        display: "flex",
        alignItems: "center",
        gap: 1,
        color: "text.secondary",
      }}
    >
      {icon}
      <Typography variant="body2" color="inherit">
        {children}
      </Typography>
    </Box>
  );
}
