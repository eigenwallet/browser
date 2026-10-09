import { Box, TextField } from "@mui/material";
import type { ReactNode } from "react";

const LINE_HEIGHT = "1.4375em";

export default function UrlLinesField({
  label,
  value,
  onChange,
  helperText,
  statuses,
  placeholder,
  minRows = 2,
  testId,
  datalistId,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  helperText: string;
  statuses: (ReactNode | null)[];
  placeholder?: string;
  minRows?: number;
  testId: string;
  datalistId?: string;
}) {
  return (
    <TextField
      fullWidth
      size="small"
      label={label}
      placeholder={placeholder}
      multiline
      minRows={minRows}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      helperText={helperText}
      slotProps={{
        input: {
          sx: { alignItems: "flex-start" },
          endAdornment: (
            <Box
              aria-hidden
              data-testid={`${testId}-status`}
              sx={{
                display: "flex",
                flexDirection: "column",
                flexShrink: 0,
                ml: 1,
                "& > *": {
                  height: LINE_HEIGHT,
                  display: "flex",
                  alignItems: "center",
                },
              }}
            >
              {statuses.map((status, index) => (
                <Box key={index}>{status}</Box>
              ))}
            </Box>
          ),
        },
        htmlInput: {
          "data-testid": testId,
          wrap: "off",
          list: datalistId,
          sx: { lineHeight: LINE_HEIGHT, whiteSpace: "pre", overflowX: "auto" },
        },
      }}
    />
  );
}
