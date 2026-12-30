import { Box, Paper, Typography, useTheme } from "@mui/material";
import type { ReactNode } from "react";
import ExpandableErrorDetails from "./ExpandableErrorDetails";

export default function RecoveryCard({
  kind,
  title,
  children,
  action,
  details,
  testId,
}: {
  kind: "connection" | "wallet" | "engine";
  title: string;
  children: ReactNode;
  action: ReactNode;
  details?: string | null;
  testId: string;
}) {
  const { palette } = useTheme();
  return (
    <Paper
      variant="outlined"
      component="section"
      data-testid={testId}
      sx={{
        m: "auto",
        width: "100%",
        maxWidth: 510,
        flexShrink: 0,
        borderRadius: 4,
        p: { xs: 2.5, sm: 5 },
        textAlign: "center",
        overflowWrap: "anywhere",
      }}
    >
      <Box role="alert">
        <Box
          component="svg"
          aria-hidden
          viewBox="0 0 94 58"
          fill="none"
          stroke="currentColor"
          strokeWidth={2.5}
          strokeLinecap="round"
          strokeLinejoin="round"
          sx={{ display: "block", width: 94, height: 58, mx: "auto", mb: 2.5 }}
        >
          {kind === "wallet" ? (
            <>
              <path d="M68 16V9L26 14q-7 1-7 7v24q0 6 6 6h44q6 0 6-6V23q0-5-6-5H21M75 29H59a5 5 0 0 0 0 10h16M60 34h1" />
              <g stroke={palette.error.main}>
                <circle cx="73" cy="14" r="12" fill={palette.background.paper} />
                <path d="M73 9v6m0 4v.2" />
              </g>
            </>
          ) : kind === "engine" ? (
            <g stroke={palette.error.main}>
              <circle cx="47" cy="29" r="21" />
              <path d="M47 18v13m0 8v.4" />
            </g>
          ) : (
            <>
              <path d="M3 31h12M38 21H24a9 9 0 0 0-9 9v2a9 9 0 0 0 9 9h14zM56 21h14a9 9 0 0 1 9 9v2a9 9 0 0 1-9 9H56zM56 26h-8m8 10h-8m31-5h12" />
              <path stroke={palette.error.main} d="M42 16l-4-7m12 7 4-7M42 46l-4 7m12-7 4 7" />
            </>
          )}
        </Box>
        <Typography component={kind === "wallet" ? "h2" : "h1"} variant="h5" fontWeight={700}>
          {title}
        </Typography>
        <Typography color="text.secondary" sx={{ maxWidth: 380, mx: "auto", mt: 1.5, mb: 3 }}>
          {children}
        </Typography>
      </Box>
      {action}
      {details != null && (
        <Box sx={{ mt: 2.5, "& summary": { mx: "auto" } }}>
          <ExpandableErrorDetails error={details} />
        </Box>
      )}
    </Paper>
  );
}
