import { Add, DeleteOutline, Refresh } from "@mui/icons-material";
import {
  Box,
  Button,
  CircularProgress,
  IconButton,
  Paper,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from "react";
import { endpointUrls } from "@/shared/lib/endpoints";
import { BOLD_LINE } from "@/shared/ui/lines";
import LiveStatus from "@/shared/ui/LiveStatus";
import { VISUALLY_HIDDEN } from "@/shared/ui/visuallyHidden";
import {
  ToneDot,
  type Tone,
} from "@/features/diagnostics/diagnosticsCommonViews";

export type UrlState =
  | { tone: "checking"; word: string }
  | { tone: Tone; word: string; detail?: string };

const MONOSPACE = { fontFamily: "monospace", fontSize: "0.9375rem" } as const;

const FIELD_HIGH = { "&.MuiButton-root": { minHeight: 48 } } as const;

export default function UrlListField({
  ref,
  label,
  value,
  onChange,
  stateOf,
  onTestAll,
  testResult = null,
  placeholder = "https://…",
  testId,
  datalistId,
}: {
  ref?: Ref<{ focus(): void }>;
  label: string;
  value: string;
  onChange: (value: string) => void;
  stateOf: (url: string) => UrlState;
  onTestAll?: () => void;
  testResult?: string | null;
  placeholder?: string;
  testId: string;
  datalistId?: string;
}) {
  const urls = endpointUrls(value);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [tested, setTested] = useState<string | null>(null);
  if (testing && testResult !== null) {
    setTesting(false);
    setTested(testResult);
  }
  const field = useRef<HTMLInputElement>(null);
  const removeButtons = useRef<(HTMLButtonElement | null)[]>([]);
  const removedAt = useRef<number | null>(null);
  useImperativeHandle(ref, () => ({ focus: () => field.current?.focus() }));
  useEffect(() => {
    const index = removedAt.current;
    if (index === null) return;
    removedAt.current = null;
    const next = removeButtons.current[Math.min(index, urls.length - 1)];
    (next ?? field.current)?.focus();
  }, [urls.length]);

  const add = () => {
    const url = draft.trim();
    const problem = addError(url, urls);
    if (problem !== null) {
      setError(problem);
      return;
    }
    onChange([...urls, url].join("\n"));
    setDraft("");
    setError(null);
  };

  return (
    <Box sx={{ display: "grid", gap: 1.5, minWidth: 0 }}>
      <Paper variant="outlined" sx={{ overflow: "hidden" }}>
        {urls.map((url, index) => (
          <UrlRow
            key={`${index} ${url}`}
            url={url}
            state={stateOf(url)}
            testId={testId}
            first={index === 0}
            removeRef={(button) => {
              removeButtons.current[index] = button;
            }}
            onRemove={() => {
              removedAt.current = index;
              onChange(urls.filter((_, other) => other !== index).join("\n"));
            }}
          />
        ))}
        {urls.length === 0 && (
          <Typography color="text.secondary" sx={{ p: 2 }}>
            No URLs yet.
          </Typography>
        )}
      </Paper>
      <Box
        sx={{
          display: "flex",
          flexWrap: { xs: "wrap", sm: "nowrap" },
          alignItems: "flex-start",
          gap: 1,
          "& > .MuiButton-root": { flex: "none" },
        }}
      >
        <TextField
          size="small"
          hiddenLabel
          fullWidth
          placeholder={placeholder}
          value={draft}
          inputRef={field}
          error={error !== null}
          helperText={error}
          onChange={(event) => {
            setDraft(event.target.value);
            setError(null);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            add();
          }}
          sx={{ flex: { xs: "1 1 100%", sm: 1 }, "& input": MONOSPACE }}
          slotProps={{
            formHelperText: { role: "alert" },
            htmlInput: {
              "aria-label": `Add a URL to ${label}`,
              "data-testid": testId,
              spellCheck: false,
              list: datalistId,
            },
          }}
        />
        <Button
          variant="contained"
          startIcon={<Add />}
          data-testid={`${testId}-add`}
          onClick={add}
          sx={FIELD_HIGH}
        >
          Add
        </Button>
        {onTestAll !== undefined && (
          <Button
            variant="outlined"
            startIcon={<Refresh />}
            data-testid={`${testId}-test-all`}
            onClick={() => {
              setTested(null);
              setTesting(urls.length > 0);
              onTestAll();
            }}
            sx={[FIELD_HIGH, { whiteSpace: "nowrap" }]}
          >
            Test all
          </Button>
        )}
        {onTestAll !== undefined && (
          <LiveStatus>{tested}</LiveStatus>
        )}
      </Box>
    </Box>
  );
}

function addError(url: string, urls: string[]): string | null {
  if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol))
    return "Enter an address that starts with http:// or https://";
  const { href } = new URL(url);
  if (urls.some((other) => URL.canParse(other) && new URL(other).href === href))
    return "This URL is already in the list";
  return null;
}

function UrlRow({
  url,
  state,
  testId,
  first,
  removeRef,
  onRemove,
}: {
  url: string;
  state: UrlState;
  testId: string;
  first: boolean;
  removeRef: Ref<HTMLButtonElement>;
  onRemove: () => void;
}) {
  const detail = "detail" in state ? state.detail : undefined;
  return (
    <Box
      data-testid={`${testId}-row`}
      sx={{
        display: "flex",
        alignItems: "center",
        gap: 1.5,
        pl: 2,
        pr: 1,
        minHeight: 46,
        borderTop: first ? 0 : `${BOLD_LINE}px solid`,
        borderColor: "divider",
      }}
    >
      {state.tone === "checking" ? (
        <CircularProgress size={12} aria-hidden />
      ) : (
        <ToneDot tone={state.tone} />
      )}
      <Typography
        data-testid={`${testId}-row-url`}
        sx={{ ...MONOSPACE, flex: 1, minWidth: 0, overflowWrap: "anywhere", py: 1 }}
      >
        {url}
      </Typography>
      <Tooltip title={detail ?? ""} describeChild>
        <Typography
          variant="body2"
          color="text.secondary"
          sx={{ flex: "none", whiteSpace: "nowrap" }}
        >
          {state.word}
          {detail !== undefined && (
            <Box component="span" sx={VISUALLY_HIDDEN}>
              : {detail}
            </Box>
          )}
        </Typography>
      </Tooltip>
      <Tooltip title="Remove">
        <IconButton
          ref={removeRef}
          size="small"
          aria-label={`Remove ${url}`}
          data-testid={`${testId}-remove`}
          onClick={onRemove}
        >
          <DeleteOutline fontSize="small" />
        </IconButton>
      </Tooltip>
    </Box>
  );
}
