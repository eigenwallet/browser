import { Typography } from "@mui/material";
import type { ReactNode } from "react";

export default function SectionHeading({ children }: { children: ReactNode }) {
  return (
    <Typography component="h2" variant="h6" fontWeight={700}>
      {children}
    </Typography>
  );
}
