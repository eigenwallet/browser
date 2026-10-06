import {
  CheckCircleOutline,
  CloudSyncOutlined,
  DevicesOutlined,
  HistoryOutlined,
  KeyOutlined,
  LockOutlined,
} from "@mui/icons-material";
import { Box, Typography } from "@mui/material";
import type { ReactNode } from "react";

const CARD_SX = {
  p: { xs: 2, sm: 3 },
  borderRadius: 4,
  border: 1,
  borderColor: "divider",
} as const;

export function WalletPrimer() {
  return (
    <Box
      data-testid="setup-wallet-primer"
      sx={{
        display: "grid",
        gridTemplateColumns: "1fr",
        gap: 1.5,
        "@media (min-width: 720px)": {
          gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
        },
      }}
    >
      <PrimerCard
        icon={<KeyOutlined />}
        title="You control the keys"
        detail="Your recovery phrase creates the Bitcoin wallet and the peer identity used for swaps."
      />
      <PrimerCard
        icon={<DevicesOutlined />}
        title="This browser remembers it"
        detail="A saved wallet belongs to this browser profile. Clearing site data removes its local copy."
      />
      <PrimerCard
        icon={<CloudSyncOutlined />}
        title="Swap records sync separately"
        detail="Configured sync servers receive encrypted swap records. They never receive your recovery phrase."
      />
    </Box>
  );
}

function PrimerCard({
  icon,
  title,
  detail,
}: {
  icon: ReactNode;
  title: string;
  detail: string;
}) {
  return (
    <Box
      sx={{
        p: { xs: 2, sm: 2.5 },
        borderRadius: 4,
        bgcolor: "action.hover",
      }}
    >
      <Box
        sx={{
          width: 42,
          height: 42,
          mb: 2,
          display: "grid",
          placeItems: "center",
          borderRadius: "50%",
          color: "primary.main",
          bgcolor: "background.default",
        }}
      >
        {icon}
      </Box>
      <Typography
        component="h2"
        variant="subtitle1"
        fontWeight={700}
        sx={{ mb: 0.75 }}
      >
        {title}
      </Typography>
      <Typography variant="body2" color="text.secondary" lineHeight={1.6}>
        {detail}
      </Typography>
    </Box>
  );
}

export function SeedIdentityDiagram() {
  return (
    <Box data-testid="setup-seed-identity" sx={CARD_SX}>
      <Typography
        component="h2"
        variant="h6"
        fontWeight={700}
        sx={{ mb: 0.75 }}
      >
        One phrase creates this wallet
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2.5 }}>
        We will generate a new recovery phrase and show it once before the
        wallet opens.
      </Typography>
      <IdentityRow
        icon={<KeyOutlined fontSize="small" />}
        title="Bitcoin keys"
        detail="Control the Bitcoin deposited into swaps."
      />
      <IdentityRow
        icon={<LockOutlined fontSize="small" />}
        title="Swap peer identity"
        detail="Lets makers recognize the same wallet between sessions."
      />
      <Box
        sx={{
          mt: 2,
          p: 1.5,
          borderRadius: 3,
          bgcolor: "action.hover",
        }}
      >
        <Typography variant="body2" fontWeight={600}>
          You will need to write the phrase down before continuing.
        </Typography>
      </Box>
    </Box>
  );
}

function IdentityRow({
  icon,
  title,
  detail,
}: {
  icon: ReactNode;
  title: string;
  detail: string;
}) {
  return (
    <Box
      sx={{
        display: "grid",
        gridTemplateColumns: "2rem 1fr",
        alignItems: "center",
        gap: 1.5,
        py: 1.25,
        borderTop: "1px solid",
        borderColor: "divider",
      }}
    >
      <Box
        sx={{
          width: 32,
          height: 32,
          display: "grid",
          placeItems: "center",
          borderRadius: "50%",
          color: "primary.main",
          bgcolor: "action.hover",
        }}
      >
        {icon}
      </Box>
      <Box>
        <Typography variant="body2" fontWeight={700}>
          {title}
        </Typography>
        <Typography variant="body2" color="text.secondary">
          {detail}
        </Typography>
      </Box>
    </Box>
  );
}

export function RecoveryBoundary() {
  return (
    <Box data-testid="setup-recovery-boundary" sx={CARD_SX}>
      <Typography component="h2" variant="h6" fontWeight={700} sx={{ mb: 2 }}>
        Know what your backup covers
      </Typography>
      <BoundaryRow
        icon={<CheckCircleOutline color="success" fontSize="small" />}
        title="Recovery phrase"
        detail="Restores your Bitcoin keys and swap peer identity on another device."
      />
      <BoundaryRow
        icon={<HistoryOutlined color="action" fontSize="small" />}
        title="Swap history"
        detail="Comes from your encrypted sync records, not from the phrase itself."
      />
      <Box
        sx={{
          mt: 2,
          p: 1.5,
          borderRadius: 3,
          bgcolor: (theme) =>
            theme.palette.mode === "dark"
              ? "rgba(255, 192, 67, 0.14)"
              : "#fff4dc",
        }}
      >
        <Typography variant="body2" fontWeight={700} sx={{ mb: 0.5 }}>
          Keep it offline
        </Typography>
        <Typography variant="body2" color="text.secondary">
          Anyone with these words can control the wallet. Eigenwallet support
          will never ask for them.
        </Typography>
      </Box>
    </Box>
  );
}

function BoundaryRow({
  icon,
  title,
  detail,
}: {
  icon: ReactNode;
  title: string;
  detail: string;
}) {
  return (
    <Box
      sx={{
        display: "grid",
        gridTemplateColumns: "1.5rem 1fr",
        gap: 1,
        py: 1.25,
        borderTop: "1px solid",
        borderColor: "divider",
      }}
    >
      <Box sx={{ pt: 0.25 }}>{icon}</Box>
      <Box>
        <Typography variant="body2" fontWeight={700}>
          {title}
        </Typography>
        <Typography variant="body2" color="text.secondary">
          {detail}
        </Typography>
      </Box>
    </Box>
  );
}
