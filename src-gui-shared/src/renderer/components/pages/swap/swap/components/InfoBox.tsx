import { Box, LinearProgress, Paper, Typography } from "@mui/material";
import { ReactNode } from "react";

type Props = {
  id?: string | null;
  title: ReactNode | null;
  mainContent: ReactNode;
  additionalContent: ReactNode;
  loading: boolean;
  progress?: { value: number; valueBuffer: number } | null;
  icon: ReactNode;
};

export default function InfoBox({
  id,
  title,
  mainContent,
  additionalContent,
  icon,
  loading,
  progress = null,
}: Props) {
  return (
    <Paper
      variant="outlined"
      id={id ?? undefined}
      sx={{
        padding: 1.5,
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
        gap: 1,
      }}
    >
      {title ? <Typography variant="subtitle1">{title}</Typography> : null}
      <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
        {icon}
        {mainContent}
      </Box>
      {progress != null ? (
        <LinearProgress
          variant="buffer"
          value={progress.value}
          valueBuffer={progress.valueBuffer}
        />
      ) : loading ? (
        <LinearProgress variant="indeterminate" />
      ) : null}
      <Box>{additionalContent}</Box>
    </Paper>
  );
}
