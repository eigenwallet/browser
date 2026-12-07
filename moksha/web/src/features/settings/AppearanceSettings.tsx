import { ToggleButton, ToggleButtonGroup } from "@mui/material";
import { Theme } from "gui-shared/components";
import { setTheme, useAppDispatch, useSettings } from "gui-shared/store";
import { useBrowserSelector } from "@/state/store";
import {
  selectThemeFollowsSystem,
  setThemeFollowsSystem,
} from "@/state/browserSettingsSlice";
import { SettingRow, SettingsList } from "./SettingRow";

type ThemeChoice = "system" | Theme;

const CHOICES: { value: ThemeChoice; label: string }[] = [
  { value: "system", label: "System" },
  { value: Theme.Light, label: "Light" },
  { value: Theme.Dark, label: "Dark" },
];

export default function AppearanceSettings() {
  const dispatch = useAppDispatch();
  const picked = useSettings((settings) => settings.theme);
  const followsSystem = useBrowserSelector(selectThemeFollowsSystem);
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
    </SettingsList>
  );
}
