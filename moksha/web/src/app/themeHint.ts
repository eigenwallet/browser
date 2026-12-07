import type { PaletteMode } from "@mui/material/styles";

export const THEME_HINT_KEY = "moksha-theme";

export function writeThemeHint(mode: PaletteMode) {
  try {
    localStorage.setItem(THEME_HINT_KEY, mode);
  } catch (error) {
    console.warn("Could not save the theme hint", error);
  }
}
