import ActionButton from "@/shared/ui/ActionButton";
import InfoOutlinedIcon from "@mui/icons-material/InfoOutlined";
import DownloadOutlined from "@mui/icons-material/DownloadOutlined";
import KeyOutlined from "@mui/icons-material/KeyOutlined";
import NorthEast from "@mui/icons-material/NorthEast";
import RefreshIcon from "@mui/icons-material/Refresh";
import AddIcon from "@mui/icons-material/Add";
import HelpOutlineIcon from "@mui/icons-material/HelpOutline";
import {
  Box,
  Button,
  CircularProgress,
  Paper,
  Tooltip,
  Typography,
} from "@mui/material";
import { useState, type ReactNode } from "react";
import { routeHash, type PlainPage } from "@/app/routes";
import { useSnackbar } from "notistack";
import { SatsAmount } from "gui-shared/components";
import {
  loadOlderPastSwaps,
  refreshWalletTransactions,
} from "@/engine-client/engine";
import { PastSwapHistory } from "@/features/past-swaps/pastSwapViews";
import { WalletActivity } from "./WalletActivity";
import { ReceiveAddressCard } from "./ReceiveAddressCard";
import {
  SettingBadge,
  SettingRow,
  SettingsList,
} from "@/features/settings/SettingRow";
import { useBrowserSelector } from "@/state/store";
import { selectEngineQuery } from "@/state/engineQueriesSlice";
import { selectSyncSummary } from "@/state/walletSyncSlice";
import { EngineState } from "@/engine-client/useEngine";
import { walletIsSyncing, walletSyncFailures } from "./walletOperationViews";
import LiveStatus from "@/shared/ui/LiveStatus";
import { downloadWalletBackup } from "@/extension/backup/walletBackup";
import { Empty, EngineButton } from "@/shared/ui/takerCommonViews";
import {
  selectBitcoinStatus,
  selectLastKnownBalance,
  selectOpenWalletId,
  selectWallet,
  selectWalletOperations,
} from "@/state/walletSlice";
import {
  selectPastSwaps,
  selectPastSwapsNextOffset,
  selectWalletTransactions,
} from "@/state/historySlice";
import { BUILD_NETWORK } from "@/shared/lib/buildNetwork";

const FAUCET_URL = "https://testnet-services.invalid/faucet";

export function WalletScreen({ engine }: { engine: EngineState }) {
  const wallet = useBrowserSelector(selectWallet);

  return (
    <Box sx={{ width: "100%", display: "grid", gap: { xs: 2, md: 3 } }}>
      {wallet === null ? (
        <Empty>no wallet yet</Empty>
      ) : (
        <>
          <WalletBalanceCard engine={engine} />
          <ReceiveAddressCard address={wallet.address} />
          <ScreenLinkCard
            title="Withdraw"
            text="Withdraw your Bitcoin to another wallet."
            page="withdraw"
            icon={<NorthEast />}
            button="Withdraw Bitcoin"
            testId="wallet-withdraw-open"
          />
          <ScreenLinkCard
            title="Seed phrase"
            text="The words that restore this wallet. Keep a copy offline."
            page="recovery"
            icon={<KeyOutlined />}
            button="View seed phrase"
            testId="wallet-recovery-open"
          />
        </>
      )}
    </Box>
  );
}

function ScreenLinkCard({
  title,
  text,
  page,
  icon,
  button,
  testId,
}: {
  title: string;
  text: string;
  page: PlainPage;
  icon: ReactNode;
  button: string;
  testId: string;
}) {
  return (
    <Paper
      variant="outlined"
      sx={{
        p: 2.5,
        display: "flex",
        alignItems: "center",
        gap: 2,
        flexWrap: "wrap",
      }}
    >
      <Box sx={{ flex: 1, minWidth: 220 }}>
        <Typography component="h2" fontWeight={700}>
          {title}
        </Typography>
        <Typography color="text.secondary">{text}</Typography>
      </Box>
      <Button
        variant="outlined"
        startIcon={icon}
        href={routeHash({ page })}
        data-testid={testId}
      >
        {button}
      </Button>
    </Paper>
  );
}

export function WalletSettings({
  engine,
  actions,
}: {
  engine: EngineState;
  actions: ReactNode;
}) {
  const wallet = useBrowserSelector(selectWallet);
  const walletSyncing = walletIsSyncing(
    wallet !== null,
    engine.activeWalletOperation,
  );

  return (
    <SettingsList>
      {wallet !== null && (
        <SettingRow
          title="Bitcoin wallet"
          control={
            <>
              <EngineButton
                engine={engine}
                testId="wallet-fast-sync"
                variant="outlined"
                loading={walletSyncing}
                command={() => ({ cmd: "sync_wallet" })}
              >
                Fast sync
              </EngineButton>
              <EngineButton
                engine={engine}
                testId="wallet-sync"
                variant="outlined"
                loading={walletSyncing}
                command={() => ({ cmd: "full_scan_wallet" })}
              >
                {walletSyncing ? "Scanning…" : "Full scan"}
              </EngineButton>
            </>
          }
        />
      )}
      <SettingRow
        title={
          <Box
            component="span"
            sx={{ display: "inline-flex", alignItems: "center", gap: 1 }}
          >
            Download backup file
            <Tooltip title={BACKUP_FILE_DETAIL}>
              <HelpOutlineIcon
                aria-label={BACKUP_FILE_DETAIL}
                fontSize="small"
                sx={{ color: "text.secondary" }}
              />
            </Tooltip>
          </Box>
        }
        badges={<SettingBadge tone="warning">Secret</SettingBadge>}
        help="Holds the seed phrase. Keep it as safe as the phrase itself."
        control={
          <ActionButton
            variant="outlined"
            disabled={wallet === null}
            onInvoke={async () => {
              if (wallet === null) throw new Error("Open a wallet first");
              await downloadWalletBackup(BUILD_NETWORK, wallet.fingerprint);
            }}
            startIcon={<DownloadOutlined />}
            data-testid="wallet-backup-download"
            sx={{ whiteSpace: "nowrap" }}
          >
            Download
          </ActionButton>
        }
      />
      {actions}
    </SettingsList>
  );
}

const BACKUP_FILE_DETAIL =
  "Unencrypted .zip file with your seed phrase and swap data. Keep it as safe as the phrase itself.";

export function PastSwaps({ engine }: { engine: EngineState }) {
  const walletId = useBrowserSelector(selectOpenWalletId);
  const swaps = useBrowserSelector(selectPastSwaps);
  const nextOffset = useBrowserSelector(selectPastSwapsNextOffset);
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

  return (
    <PastSwapHistory
      key={walletId}
      hasMore={nextOffset !== undefined}
      swaps={swaps}
      status={status}
      onRetry={loadOlderPastSwaps}
      engineDied={engine.lifecycle.phase === "dead"}
      syncing={syncing}
    />
  );
}

export function WalletActivityPane({ engine }: { engine: EngineState }) {
  const transactions = useBrowserSelector(selectWalletTransactions);
  const status = useBrowserSelector((state) =>
    selectEngineQuery(state, "walletTransactions"),
  );

  return (
    <WalletActivity
      transactions={transactions}
      status={status}
      onRetry={refreshWalletTransactions}
      engineDied={engine.lifecycle.phase === "dead"}
    />
  );
}

export function GetBitcoinButton() {
  const [pending, setPending] = useState(false);
  const { enqueueSnackbar } = useSnackbar();

  const address = useBrowserSelector(selectWallet)?.address;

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
  const address = useBrowserSelector(selectWallet)?.address;
  const reloading = walletIsSyncing(
    engine.walletOpen,
    engine.activeWalletOperation,
  );
  const sats =
    bitcoin != null
      ? bitcoin.confirmed_sats + bitcoin.pending_sats
      : reloading && lastKnown != null && lastKnown.address === address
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
        <CircularProgress size="0.8em" color="inherit" aria-label="Syncing" />
      )}
      {sats == null ? "—" : <SatsAmount amount={sats} />}
      {reloading && spinnerAfter && (
        <CircularProgress
          size="0.6em"
          color="inherit"
          aria-label="Syncing"
          sx={{ color: "text.secondary" }}
        />
      )}
    </Typography>
  );
}

function WalletSyncAnnouncement({ engine }: { engine: EngineState }) {
  const syncing = walletIsSyncing(
    engine.walletOpen,
    engine.activeWalletOperation,
  );
  const failed = useBrowserSelector(
    (state) =>
      walletSyncFailures(selectWalletOperations(state), true).length > 0,
  );
  const [text, setText] = useState<string | null>(null);
  const [sawSyncing, setSawSyncing] = useState(false);
  if (syncing !== sawSyncing) {
    setSawSyncing(syncing);
    if (syncing) setText("Syncing the wallet");
    else setText(engine.walletOpen && !failed ? "Wallet synced" : null);
  }
  return <LiveStatus>{engine.walletOpen ? text : null}</LiveStatus>;
}

function WalletBalanceCard({ engine }: { engine: EngineState }) {
  const bitcoin = useBrowserSelector(selectBitcoinStatus);
  return (
    <Paper
      variant="outlined"
      sx={{
        display: "flex",
        alignItems: "center",
        gap: 2,
        p: 2.5,
        overflow: "hidden",
      }}
    >
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography
          component="h2"
          variant="body2"
          fontWeight={500}
          color="text.secondary"
        >
          Bitcoin balance
        </Typography>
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
      <EngineButton
        engine={engine}
        testId="wallet-refresh"
        variant="text"
        ariaLabel="Refresh the wallet"
        tooltipTitle="Refresh the wallet"
        loading={walletIsSyncing(
          engine.walletOpen,
          engine.activeWalletOperation,
        )}
        showProgress={false}
        sx={{ minWidth: 0, p: 1, borderRadius: 2, color: "text.secondary" }}
        command={() => ({ cmd: "sync_wallet" })}
      >
        <RefreshIcon />
      </EngineButton>
      <WalletSyncAnnouncement engine={engine} />
    </Paper>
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
