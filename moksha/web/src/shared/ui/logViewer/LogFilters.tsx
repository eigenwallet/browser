import {
  Box,
  Button,
  Checkbox,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  ToggleButton,
  Tooltip,
} from "@mui/material";
import { CheckRounded, ExpandMoreRounded } from "@mui/icons-material";
import { useId, useState, type ReactNode } from "react";
import { LEVEL_LABEL, LEVELS, type Level, type SourceFilter } from "./logLines";

const LEVEL_COLOR: Record<Level, string> = {
  ERROR: "error.tint",
  WARN: "warning.tint",
  INFO: "text.primary",
  DEBUG: "text.secondary",
  TRACE: "text.secondary",
};

const LEVEL_NAME: Record<Level, string> = {
  ERROR: "Errors",
  WARN: "Warnings",
  INFO: "Info",
  DEBUG: "Debug",
  TRACE: "Trace",
};

const PROBLEMS = [
  { level: "ERROR", color: "error", name: "error" },
  { level: "WARN", color: "warning", name: "warning" },
] as const;

const SOURCES: readonly { value: SourceFilter; label: string }[] = [
  { value: "all", label: "All origins" },
  { value: "engine", label: "Engine" },
  { value: "js", label: "JS" },
];

function MenuButton({
  testId,
  label,
  menu,
  children,
}: {
  testId: string;
  label: string;
  menu: (close: () => void) => ReactNode;
  children: ReactNode;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const menuId = useId();
  const close = () => setAnchor(null);
  return (
    <>
      <Button
        variant="outlined"
        size="small"
        data-testid={testId}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        aria-controls={anchor === null ? undefined : menuId}
        endIcon={<ExpandMoreRounded />}
        onClick={(event) => setAnchor(event.currentTarget)}
        sx={{ flex: "none", whiteSpace: "nowrap" }}
      >
        {children}
      </Button>
      <Menu
        id={menuId}
        anchorEl={anchor}
        open={anchor !== null}
        onClose={close}
        anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
        slotProps={{ list: { dense: true, "aria-label": label } }}
      >
        {menu(close)}
      </Menu>
    </>
  );
}

function levelsSummary(levels: ReadonlySet<Level>): string {
  if (levels.size === LEVELS.length) return "All levels";
  if (levels.size === 0) return "No levels";
  if (levels.size > 2) return `${levels.size} levels`;
  return LEVELS.filter((level) => levels.has(level))
    .map((level) => LEVEL_LABEL[level])
    .join(", ");
}

export function LevelMenu({
  levels,
  counts,
  onToggle,
}: {
  levels: ReadonlySet<Level>;
  counts: Record<Level, number>;
  onToggle: (level: Level) => void;
}) {
  const summary = levelsSummary(levels);
  const problems = PROBLEMS.filter(({ level }) => counts[level] > 0);
  const label = [
    `Levels: ${summary}`,
    ...problems.map(
      ({ level, name }) =>
        `${counts[level].toLocaleString()} ${name}${counts[level] === 1 ? "" : "s"}`,
    ),
  ].join(", ");
  return (
    <MenuButton
      testId="log-levels"
      label={label}
      menu={() =>
        LEVELS.map((level) => (
          <MenuItem
            key={level}
            role="menuitemcheckbox"
            aria-checked={levels.has(level)}
            aria-label={`${LEVEL_NAME[level]}, ${counts[level].toLocaleString()} line${counts[level] === 1 ? "" : "s"}`}
            data-testid={`log-level-${level}`}
            onClick={() => onToggle(level)}
          >
            <ListItemIcon>
              <Checkbox
                size="small"
                checked={levels.has(level)}
                tabIndex={-1}
                disableRipple
                sx={{ p: 0 }}
                slotProps={{ input: { "aria-hidden": true } }}
              />
            </ListItemIcon>
            <ListItemText
              slotProps={{
                primary: {
                  sx: { fontWeight: 700, color: LEVEL_COLOR[level] },
                },
              }}
            >
              {LEVEL_LABEL[level]}
            </ListItemText>
            <Box
              component="span"
              sx={{
                ml: 3,
                color: "text.secondary",
                fontVariantNumeric: "tabular-nums",
              }}
            >
              {counts[level].toLocaleString()}
            </Box>
          </MenuItem>
        ))
      }
    >
      {summary}
      {problems.map(({ level, color }) => (
        <Box
          key={level}
          component="span"
          aria-hidden
          data-testid={`log-level-badge-${level}`}
          sx={{
            ml: 0.75,
            px: 0.75,
            borderRadius: 999,
            bgcolor: `${color}.main`,
            color: `${color}.contrastText`,
            fontSize: "0.6875rem",
            fontWeight: 700,
            lineHeight: "18px",
            fontVariantNumeric: "tabular-nums",
          }}
        >
          {counts[level].toLocaleString()}
        </Box>
      ))}
    </MenuButton>
  );
}

export function OriginMenu({
  source,
  onChange,
}: {
  source: SourceFilter;
  onChange: (source: SourceFilter) => void;
}) {
  const shown = SOURCES.find(({ value }) => value === source)!;
  return (
    <MenuButton
      testId="log-origin"
      label={`Origin: ${shown.label}`}
      menu={(close) =>
        SOURCES.map(({ value, label }) => (
          <MenuItem
            key={value}
            role="menuitemradio"
            aria-checked={source === value}
            selected={source === value}
            data-testid={`log-origin-${value}`}
            onClick={() => {
              onChange(value);
              close();
            }}
          >
            <ListItemIcon>
              {source === value && <CheckRounded fontSize="small" />}
            </ListItemIcon>
            {label}
          </MenuItem>
        ))
      }
    >
      {shown.label}
    </MenuButton>
  );
}

export function OptionToggle({
  testId,
  label,
  icon,
  on,
  onChange,
}: {
  testId: string;
  label: string;
  icon: ReactNode;
  on: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <Tooltip title={label}>
      <ToggleButton
        value={testId}
        size="small"
        data-testid={testId}
        aria-label={label}
        selected={on}
        onChange={() => onChange(!on)}
        sx={{ flex: "none", p: 0.75 }}
      >
        {icon}
      </ToggleButton>
    </Tooltip>
  );
}
