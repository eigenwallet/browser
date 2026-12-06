import { Box, ToggleButton, ToggleButtonGroup } from "@mui/material";
import type { Theme as MuiTheme } from "@mui/material/styles";
import { Theme } from "gui-shared/components";
import { setTheme, useAppDispatch, useSettings } from "gui-shared/store";
import { namedBrowserThemes } from "@/app/theme";
import { useBrowserSelector } from "@/state/store";
import {
  selectDarkTheme,
  selectLightTheme,
  selectThemeFollowsSystem,
  setDarkTheme,
  setLightTheme,
  setThemeFollowsSystem,
} from "@/state/browserSettingsSlice";
import {
  DARK_THEME_NAMES,
  LIGHT_THEME_NAMES,
  type DarkThemeName,
  type LightThemeName,
} from "@/shared/lib/themeNames";
import { SettingRow, SettingsList } from "./SettingRow";

type ThemeChoice = "system" | Theme;

const CHOICES: { value: ThemeChoice; label: string }[] = [
  { value: "system", label: "System" },
  { value: Theme.Light, label: "Light" },
  { value: Theme.Dark, label: "Dark" },
];

const THEME_LABELS: Record<LightThemeName | DarkThemeName, string> = {
  paper: "Paper",
  sand: "Sand",
  mist: "Mist",
  charcoal: "Charcoal",
  midnight: "Midnight",
  black: "Black",
};

export default function AppearanceSettings() {
  const dispatch = useAppDispatch();
  const picked = useSettings((settings) => settings.theme);
  const followsSystem = useBrowserSelector(selectThemeFollowsSystem);
  const lightTheme = useBrowserSelector(selectLightTheme);
  const darkTheme = useBrowserSelector(selectDarkTheme);
  const choose = (choice: ThemeChoice) => {
    dispatch(setThemeFollowsSystem(choice === "system"));
    if (choice !== "system") dispatch(setTheme(choice));
  };
  return (
    <SettingsList>
      <SettingRow
        title="Theme"
        help="System follows the light or dark mode of this device."
        control={
          <ToggleButtonGroup
            exclusive
            size="small"
            aria-label="Theme"
            data-testid="settings-theme"
            value={followsSystem ? "system" : picked}
            onChange={(_, choice: ThemeChoice | null) => {
              if (choice !== null) choose(choice);
            }}
          >
            {CHOICES.map(({ value, label }) => (
              <ToggleButton
                key={value}
                value={value}
                data-testid={`settings-theme-${value}`}
                sx={{ px: 2 }}
              >
                {label}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
        }
      />
      <SettingRow
        title="Light theme"
        help="Shown in light mode."
        control={
          <ThemeNameChoice
            mode={Theme.Light}
            names={LIGHT_THEME_NAMES}
            themes={namedBrowserThemes[Theme.Light]}
            value={lightTheme}
            onChoose={(name) => dispatch(setLightTheme(name))}
          />
        }
      />
      <SettingRow
        title="Dark theme"
        help="Shown in dark mode."
        control={
          <ThemeNameChoice
            mode={Theme.Dark}
            names={DARK_THEME_NAMES}
            themes={namedBrowserThemes[Theme.Dark]}
            value={darkTheme}
            onChoose={(name) => dispatch(setDarkTheme(name))}
          />
        }
      />
    </SettingsList>
  );
}

function ThemeNameChoice<Name extends LightThemeName | DarkThemeName>({
  mode,
  names,
  themes,
  value,
  onChoose,
}: {
  mode: Theme;
  names: readonly Name[];
  themes: Record<Name, MuiTheme>;
  value: Name;
  onChoose: (name: Name) => void;
}) {
  return (
    <ToggleButtonGroup
      exclusive
      size="small"
      aria-label={mode === Theme.Light ? "Light theme" : "Dark theme"}
      data-testid={`settings-${mode}-theme`}
      value={value}
      onChange={(_, name: Name | null) => {
        if (name !== null) onChoose(name);
      }}
    >
      {names.map((name) => {
        const { background } = themes[name].palette;
        return (
          <ToggleButton
            key={name}
            value={name}
            data-testid={`settings-${mode}-theme-${name}`}
            sx={{ px: 1.5, gap: 1 }}
          >
            <Box
              aria-hidden
              sx={{
                width: 16,
                height: 16,
                flex: "none",
                borderRadius: "50%",
                border: "1px solid",
                borderColor: "divider",
                background: `linear-gradient(135deg, ${background.default} 50%, ${background.paper} 50%)`,
              }}
            />
            {THEME_LABELS[name]}
          </ToggleButton>
        );
      })}
    </ToggleButtonGroup>
  );
}
