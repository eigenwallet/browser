import { Box, Paper, Typography } from "@mui/material";
import {
  AccountBalanceWalletOutlined,
  LockOutlined,
  StorageOutlined,
} from "@mui/icons-material";
import type { ReactNode } from "react";

const DESCRIPTION =
  "This browser encrypts the swap data and sends it to the sync server. A wallet restored from the seed phrase in another browser gets the data from the server and decrypts it.";

function Stop({ icon, name }: { icon: ReactNode; name: string }) {
  return (
    <Box
      sx={{ display: "grid", justifyItems: "center", gap: 0.75, flex: "none" }}
    >
      <Box
        sx={{
          width: 44,
          height: 44,
          display: "grid",
          placeItems: "center",
          borderRadius: 3,
          bgcolor: "action.hover",
        }}
      >
        {icon}
      </Box>
      <Typography
        variant="body2"
        fontWeight={500}
        sx={{ whiteSpace: "nowrap" }}
      >
        {name}
      </Typography>
    </Box>
  );
}

function Way({ part, label }: { part: "upload" | "download"; label: string }) {
  return (
    <Box sx={{ flex: 1, minWidth: 48, display: "grid", gap: 0.75 }}>
      <Box sx={{ position: "relative", height: 44 }}>
        <Box
          sx={{
            position: "absolute",
            inset: "50% 0 auto 0",
            borderTop: "2px dashed",
            borderColor: "divider",
          }}
        />
        <Box
          sx={{
            position: "absolute",
            top: "50%",
            left: "50%",
            width: 24,
            height: 24,
            m: "-12px 0 0 -12px",
            display: "grid",
            placeItems: "center",
            borderRadius: "50%",
            bgcolor: "primary.main",
            color: "primary.contrastText",
            "@media (prefers-reduced-motion: no-preference)": {
              "@keyframes sync-upload": {
                "0%": { left: "0%", opacity: 0 },
                "5%": { opacity: 1 },
                "40%": { left: "100%", opacity: 1 },
                "45%, 100%": { left: "100%", opacity: 0 },
              },
              "@keyframes sync-download": {
                "0%, 50%": { left: "0%", opacity: 0 },
                "55%": { opacity: 1 },
                "90%": { left: "100%", opacity: 1 },
                "95%, 100%": { left: "100%", opacity: 0 },
              },
              animation: `sync-${part} 5s ease-in-out infinite`,
            },
          }}
        >
          <LockOutlined sx={{ fontSize: 14 }} />
        </Box>
      </Box>
      <Typography
        variant="body2"
        color="text.secondary"
        sx={{ textAlign: "center", fontSize: 12 }}
      >
        {label}
      </Typography>
    </Box>
  );
}

export default function SyncAnimation() {
  return (
    <Paper
      variant="outlined"
      role="img"
      aria-label={DESCRIPTION}
      data-testid="sync-animation"
      sx={{ p: 2.5, mb: 1 }}
    >
      <Box
        aria-hidden
        sx={{
          display: "flex",
          alignItems: "flex-start",
          gap: 1.5,
          maxWidth: 560,
          mx: "auto",
        }}
      >
        <Stop icon={<AccountBalanceWalletOutlined />} name="This browser" />
        <Way part="upload" label="Encrypted swap data" />
        <Stop icon={<StorageOutlined />} name="Sync server" />
        <Way part="download" label="Restore from the seed phrase" />
        <Stop icon={<AccountBalanceWalletOutlined />} name="Another browser" />
      </Box>
    </Paper>
  );
}
