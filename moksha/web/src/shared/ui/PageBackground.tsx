import { GlobalStyles } from "@mui/material";
import type { Theme } from "@mui/material/styles";

export default function PageBackground({
  color,
}: {
  color: (theme: Theme) => string;
}) {
  return (
    <GlobalStyles
      styles={(theme) => ({ "html:root": { backgroundColor: color(theme) } })}
    />
  );
}
