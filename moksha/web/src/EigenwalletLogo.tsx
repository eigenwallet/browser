import { Box } from "@mui/material";
import eigenwalletLogo from "./assets/eigen-orangefren-hug-rounded.svg";

export default function EigenwalletLogo() {
  return (
    <Box
      component="img"
      src={eigenwalletLogo}
      alt="eigenwallet"
      sx={{
        display: "block",
        flexShrink: 0,
        width: "auto",
        height: 32,
      }}
    />
  );
}
