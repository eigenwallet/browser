import type { PaletteMode } from "@mui/material/styles";

export const THEME_HINT_KEY = "moksha-theme";
export const DESK_HINT_KEY = "moksha-desk";

export function writeThemeHint(mode: PaletteMode, desk: string) {
  try {
    localStorage.setItem(THEME_HINT_KEY, mode);
    localStorage.setItem(DESK_HINT_KEY, desk);
  } catch (error) {
    console.warn("Could not save the theme hint", error);
  }
}
