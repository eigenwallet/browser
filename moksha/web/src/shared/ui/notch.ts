import { type Theme } from "@mui/material";
import { type SystemStyleObject } from "@mui/system";
import { BOLD_LINE } from "@/shared/ui/lines";

export const notchSx: SystemStyleObject<Theme> = {
  minHeight: 0,
  minWidth: 0,
  px: 1.25,
  py: 0.375,
  fontFamily: "inherit",
  fontSize: "0.75rem",
  lineHeight: 1.4,
  textTransform: "none",
  color: "text.secondary",
  bgcolor: "background.paper",
  border: `${BOLD_LINE}px solid`,
  borderColor: "divider",
  borderBottom: 0,
  borderRadius: "8px 8px 0 0",
  "&:hover": {
    color: "text.primary",
    bgcolor: "action.hover",
  },
};
