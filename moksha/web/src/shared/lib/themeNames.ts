export const LIGHT_THEME_NAMES = ["paper", "sand", "mist"] as const;
export const DARK_THEME_NAMES = ["charcoal", "midnight", "black"] as const;

export type LightThemeName = (typeof LIGHT_THEME_NAMES)[number];
export type DarkThemeName = (typeof DARK_THEME_NAMES)[number];

export const DEFAULT_LIGHT_THEME: LightThemeName = "paper";
export const DEFAULT_DARK_THEME: DarkThemeName = "charcoal";
