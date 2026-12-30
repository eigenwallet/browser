import { Box, Button } from "@mui/material";
import { alpha, type Theme } from "@mui/material/styles";
import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import { VList, type VListHandle } from "virtua";
import { VISUALLY_HIDDEN } from "../visuallyHidden";
import { firstAtOrAfter, LEVEL_LABEL, type LogRow } from "./logLines";

const ROW_HEIGHT = 24;
const USER_INPUT_MS = 400;
const AT_END_PX = 6;
const THUMB_MIN_PX = 28;

const time = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  fractionalSecondDigits: 3,
  hourCycle: "h23",
});

export interface Selecting {
  add: boolean;
  range: boolean;
}

interface Anchor {
  order: number;
  past: number;
}

export default function LogList({
  rows,
  query,
  open,
  selected,
  hasSelection,
  cursor,
  following,
  newLines,
  label,
  onFollowingChange,
  onSelect,
  onSelectAll,
  onClearSelection,
  onCopySelection,
  onCopyRow,
  onToggleOpen,
}: {
  rows: LogRow[];
  query: string;
  open: ReadonlySet<number>;
  selected: ReadonlySet<number>;
  hasSelection: boolean;
  cursor: number | null;
  following: boolean;
  newLines: number;
  label: string;
  onFollowingChange: (following: boolean) => void;
  onSelect: (index: number, how: Selecting) => void;
  onSelectAll: () => void;
  onClearSelection: () => void;
  onCopySelection: () => void;
  onCopyRow: (row: LogRow) => void;
  onToggleOpen: (index: number) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const optionId = `${useId()}-option-`;
  const list = useRef<VListHandle>(null);
  const bar = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLDivElement>(null);
  const lastOffset = useRef(0);
  const userInputAt = useRef(0);
  const idle = useRef<ReturnType<typeof setTimeout>>(undefined);
  const shown = useRef<LogRow[]>([]);
  const anchor = useRef<Anchor | null>(null);

  const userInput = () => {
    userInputAt.current = performance.now();
  };

  const onScroll = (offset: number) => {
    paintScrollbar(list, bar, thumb);
    bar.current?.classList.add("active");
    clearTimeout(idle.current);
    idle.current = setTimeout(
      () => bar.current?.classList.remove("active"),
      900,
    );

    const handle = list.current;
    if (handle === null) return;
    anchor.current = topLine(handle, shown.current, offset);
    const byUser = performance.now() - userInputAt.current < USER_INPUT_MS;
    if (byUser && following && offset < lastOffset.current - 1) {
      onFollowingChange(false);
    } else if (
      byUser &&
      !following &&
      offset + handle.viewportSize >= handle.scrollSize - AT_END_PX
    ) {
      onFollowingChange(true);
    }
    lastOffset.current = offset;
  };

  useLayoutEffect(() => {
    const handle = list.current;
    if (handle !== null && rows.length > 0) {
      if (following) {
        handle.scrollToIndex(rows.length - 1, { align: "end" });
      } else if (rows !== shown.current && anchor.current !== null) {
        const index = firstAtOrAfter(rows, anchor.current.order);
        handle.scrollTo(handle.getItemOffset(index) + anchor.current.past);
      }
    }
    shown.current = rows;
    paintScrollbar(list, bar, thumb);
  });

  useEffect(() => () => clearTimeout(idle.current), []);

  useEffect(() => {
    const scroller = root.current?.querySelector(".log-scroller");
    if (scroller == null || scroller.firstElementChild === null) {
      throw new Error("The log list rendered no scroller");
    }
    const observer = new ResizeObserver(() => paintScrollbar(list, bar, thumb));
    observer.observe(scroller);
    observer.observe(scroller.firstElementChild);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const target = bar.current;
    if (target === null) throw new Error("The log list rendered no scrollbar");
    const onWheel = (event: WheelEvent) => {
      const handle = list.current;
      if (handle === null) return;
      event.preventDefault();
      userInputAt.current = performance.now();
      const unit =
        event.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? ROW_HEIGHT
          : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
            ? handle.viewportSize
            : 1;
      handle.scrollBy(event.deltaY * unit);
    };
    target.addEventListener("wheel", onWheel, { passive: false });
    return () => target.removeEventListener("wheel", onWheel);
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    userInput();
    const modifier = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (modifier && key === "c") {
      if (window.getSelection()?.toString()) return;
      if (!hasSelection) return;
      event.preventDefault();
      onCopySelection();
      return;
    }
    if (modifier && key === "a") {
      event.preventDefault();
      onSelectAll();
      return;
    }
    if (event.key === "Escape" && hasSelection) {
      event.preventDefault();
      onClearSelection();
      return;
    }
    const next = nextCursor(event.key, cursor, rows.length);
    if (next !== undefined) {
      event.preventDefault();
      if (next === null) return;
      onSelect(next, { add: false, range: event.shiftKey });
      list.current?.scrollToIndex(next, { align: "nearest" });
      return;
    }
    if (event.key === "Enter" && cursor !== null) {
      event.preventDefault();
      onToggleOpen(cursor);
    }
  };

  const onBarPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const handle = list.current;
    if (handle === null || bar.current === null || thumb.current === null)
      return;
    event.preventDefault();
    userInput();
    const track = bar.current.clientHeight;
    const size = thumb.current.offsetHeight;
    const range = handle.scrollSize - handle.viewportSize;
    const perPixel = range / (track - size);
    let startOffset = handle.scrollOffset;
    if (event.target !== thumb.current) {
      const y = event.clientY - bar.current.getBoundingClientRect().top;
      startOffset = Math.min(range, Math.max(0, (y - size / 2) * perPixel));
      handle.scrollTo(startOffset);
    }
    const startY = event.clientY;
    const target = bar.current;
    target.setPointerCapture(event.pointerId);
    target.classList.add("dragging");
    const move = (moved: globalThis.PointerEvent) => {
      userInput();
      handle.scrollTo(startOffset + (moved.clientY - startY) * perPixel);
    };
    const up = () => {
      target.classList.remove("dragging");
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  };

  return (
    <Box ref={root} onWheel={userInput} onTouchMove={userInput} sx={listSx}>
      <VList
        ref={list}
        count={rows.length}
        itemSize={ROW_HEIGHT}
        onScroll={onScroll}
        onKeyDown={onKeyDown}
        className="log-scroller"
        tabIndex={0}
        role="listbox"
        aria-label={label}
        aria-multiselectable
        aria-activedescendant={
          cursor === null ? undefined : `${optionId}${cursor}`
        }
        keepMounted={cursor === null ? undefined : [cursor]}
      >
        {(index) => (
          <Row
            key={rows[index].head.order}
            id={`${optionId}${index}`}
            row={rows[index]}
            index={index}
            query={query}
            open={open.has(rows[index].head.order)}
            selected={selected.has(rows[index].head.order)}
            current={cursor === index}
            onSelect={onSelect}
            onToggleOpen={onToggleOpen}
            onCopy={onCopyRow}
          />
        )}
      </VList>
      <div
        ref={bar}
        className="log-scrollbar"
        aria-hidden
        onPointerDown={onBarPointerDown}
      >
        <div ref={thumb} className="log-thumb" />
      </div>
      {rows.length === 0 && <div className="log-empty">No lines match</div>}
      {!following && newLines > 0 && (
        <Button
          variant="contained"
          size="small"
          className="log-new"
          onClick={() => onFollowingChange(true)}
        >
          ↓ {newLines.toLocaleString()} new line{newLines === 1 ? "" : "s"}
        </Button>
      )}
    </Box>
  );
}

function paintScrollbar(
  list: RefObject<VListHandle | null>,
  bar: RefObject<HTMLDivElement | null>,
  thumb: RefObject<HTMLDivElement | null>,
) {
  const handle = list.current;
  if (handle === null || bar.current === null || thumb.current === null) return;
  const range = handle.scrollSize - handle.viewportSize;
  bar.current.hidden = range <= 1;
  if (range <= 1) return;
  const track = bar.current.clientHeight;
  const size = Math.max(
    THUMB_MIN_PX,
    (track * handle.viewportSize) / handle.scrollSize,
  );
  thumb.current.style.height = `${size}px`;
  thumb.current.style.transform = `translateY(${(handle.scrollOffset / range) * (track - size)}px)`;
}

function topLine(
  handle: VListHandle,
  rows: LogRow[],
  offset: number,
): Anchor | null {
  if (rows.length === 0) return null;
  let low = 0;
  let high = rows.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (handle.getItemOffset(middle) <= offset) low = middle;
    else high = middle - 1;
  }
  return {
    order: rows[low].head.order,
    past: offset - handle.getItemOffset(low),
  };
}

function nextCursor(
  key: string,
  cursor: number | null,
  count: number,
): number | null | undefined {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(key)) return undefined;
  if (count === 0) return null;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  const step = key === "ArrowDown" ? 1 : -1;
  if (cursor === null) return step > 0 ? 0 : count - 1;
  return Math.max(0, Math.min(count - 1, cursor + step));
}

function Row({
  id,
  row,
  index,
  query,
  open,
  selected,
  current,
  onSelect,
  onToggleOpen,
  onCopy,
}: {
  id: string;
  row: LogRow;
  index: number;
  query: string;
  open: boolean;
  selected: boolean;
  current: boolean;
  onSelect: (index: number, how: Selecting) => void;
  onToggleOpen: (index: number) => void;
  onCopy: (row: LogRow) => void;
}) {
  const { head, lines } = row;
  const repeats = lines.length;
  const className = [
    "log-row",
    head.level === null ? "raw" : head.level,
    open && "open",
    selected && "selected",
    current && "current",
  ]
    .filter(Boolean)
    .join(" ");

  const onClick = (event: MouseEvent) => {
    if ((event.target as Element).closest(".log-details") !== null) return;
    onSelect(index, {
      add: event.metaKey || event.ctrlKey,
      range: event.shiftKey,
    });
  };
  const stop = (action: () => void) => (event: MouseEvent) => {
    event.stopPropagation();
    action();
  };
  const keepFocus = (event: MouseEvent) => event.preventDefault();

  return (
    <div
      id={id}
      className={className}
      role="option"
      aria-selected={selected}
      onClick={onClick}
      onDoubleClick={(event) => {
        if ((event.target as Element).closest(".log-details") === null)
          onToggleOpen(index);
      }}
    >
      <div className="log-line">
        <button
          type="button"
          className="log-toggle"
          tabIndex={-1}
          aria-hidden="true"
          onMouseDown={keepFocus}
          onClick={stop(() => onToggleOpen(index))}
        >
          ▶
        </button>
        <span className="log-time">{displayTime(head.timestamp)}</span>
        <span className="log-level">
          {head.level === null ? "" : LEVEL_LABEL[head.level]}
        </span>
        <span
          className="log-crate"
          title={head.target}
          data-source={head.source}
        >
          {head.source === "js"
            ? `JS·${head.jsContext}`
            : head.target.split("::")[0]}
        </span>
        <span className="log-message">
          <Highlight text={head.message} query={query} />
          {head.fields.length > 0 && (
            <span className="log-fields">
              {head.fields.map(([key, value]) => (
                <Fragment key={key}>
                  {" "}
                  <i>{key}</i>=<Highlight text={shorten(value)} query={query} />
                </Fragment>
              ))}
            </span>
          )}
        </span>
        {repeats > 1 && (
          <span className="log-count">×{repeats.toLocaleString()}</span>
        )}
        {open && <span style={VISUALLY_HIDDEN}>, expanded</span>}
      </div>
      <button
        type="button"
        className="log-copy"
        tabIndex={-1}
        aria-hidden="true"
        onMouseDown={keepFocus}
        onClick={stop(() => onCopy(row))}
      >
        Copy{repeats > 1 ? ` ${repeats.toLocaleString()}` : ""}
      </button>
      {open && (
        <div className="log-details">
          <div>
            <b>message</b> <Highlight text={head.message} query={query} />
          </div>
          {head.timestamp !== null && (
            <div>
              <b>time</b> {head.timestamp}
            </div>
          )}
          {head.target !== "" && (
            <div>
              <b>{head.source === "js" ? "context" : "target"}</b> {head.target}
            </div>
          )}
          {head.spans !== "" && (
            <div>
              <b>spans</b> {head.spans}
            </div>
          )}
          {head.fields.map(([key, value]) => (
            <div key={key}>
              <b>{key}</b> <Highlight text={value} query={query} />
            </div>
          ))}
          {repeats > 1 && (
            <div>
              <b>repeated</b> {repeats.toLocaleString()} times until{" "}
              {displayTime(lines[repeats - 1].timestamp)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Highlight({ text, query }: { text: string; query: string }) {
  if (query === "") return text;
  const lower = text.toLowerCase();
  const parts: React.ReactNode[] = [];
  let from = 0;
  for (
    let at = lower.indexOf(query);
    at !== -1;
    at = lower.indexOf(query, from)
  ) {
    parts.push(
      text.slice(from, at),
      <mark key={at}>{text.slice(at, at + query.length)}</mark>,
    );
    from = at + query.length;
  }
  parts.push(text.slice(from));
  return parts;
}

function shorten(value: string): string {
  return value.length > 22 && /^[0-9a-zA-Z-]+$/.test(value)
    ? `${value.slice(0, 8)}…${value.slice(-4)}`
    : value;
}

function displayTime(timestamp: string | null): string {
  if (timestamp === null) return "";
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? timestamp : time.format(date);
}

const listSx = {
  position: "relative",
  containerType: "inline-size",
  flex: 1,
  minHeight: 0,
  borderRadius: 3,
  bgcolor: "action.hover",
  overflow: "hidden",
  "& .log-scroller": {
    height: "100% !important",
    outline: 0,
    scrollbarWidth: "none",
    "&::-webkit-scrollbar": { display: "none" },
    "&:focus-visible": { boxShadow: "inset 0 0 0 2px", borderRadius: 3 },
  },
  "& mark": {
    bgcolor: (theme: Theme) => alpha(theme.palette.warning.main, 0.35),
    color: "text.primary",
    borderRadius: "2px",
  },
  "& .log-row": {
    position: "relative",
    overflow: "hidden",
    fontFamily: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
    fontSize: 12,
    lineHeight: `${ROW_HEIGHT}px`,
    userSelect: "none",
    cursor: "default",
    "&:hover": { bgcolor: "action.hover" },
    "&:hover .log-copy": { display: "inline-flex" },
  },
  "& .log-line": {
    display: "flex",
    gap: "10px",
    height: ROW_HEIGHT,
    pl: "2px",
    pr: "18px",
    whiteSpace: "nowrap",
  },
  "& .log-toggle": {
    flex: "none",
    width: ROW_HEIGHT,
    height: ROW_HEIGHT,
    mr: "-10px",
    p: 0,
    border: 0,
    bgcolor: "transparent",
    color: "text.secondary",
    font: "inherit",
    fontSize: 9,
    lineHeight: `${ROW_HEIGHT}px`,
    cursor: "pointer",
    "&:hover": { color: "text.primary" },
  },
  "& .open .log-toggle": { transform: "rotate(90deg)" },
  "& .log-time": {
    flex: "none",
    width: 86,
    color: "text.secondary",
    fontVariantNumeric: "tabular-nums",
  },
  "& .log-level": { flex: "none", width: 26, fontWeight: 700 },
  "& .log-crate": {
    flex: "none",
    width: 118,
    color: "text.secondary",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  "& .log-message": {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  "& .log-fields": { color: "text.disabled" },
  "& .log-fields i": { fontStyle: "normal", color: "text.secondary" },
  "& .log-count": {
    flex: "none",
    alignSelf: "center",
    height: 18,
    lineHeight: "18px",
    px: "5px",
    borderRadius: 1,
    fontSize: 11,
    color: "text.secondary",
    bgcolor: "action.selected",
  },
  "& .log-copy": {
    display: "none",
    position: "absolute",
    right: 18,
    top: "2px",
    height: 20,
    alignItems: "center",
    px: "7px",
    border: 1,
    borderColor: "divider",
    borderRadius: 1,
    bgcolor: "background.paper",
    color: "text.secondary",
    fontFamily: "inherit",
    fontSize: 11,
    cursor: "pointer",
    "&:hover": { color: "text.primary" },
  },
  "& .log-details": {
    pl: "144px",
    pr: 2,
    pb: "6px",
    fontSize: 12,
    lineHeight: "17px",
    color: "text.secondary",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    userSelect: "text",
    cursor: "text",
    "& b": { color: "text.primary", fontWeight: 500 },
  },
  "& .ERROR": {
    bgcolor: (theme: Theme) => alpha(theme.palette.error.main, 0.11),
  },
  "& .ERROR .log-level": { color: "error.tint" },
  "& .WARN .log-level": { color: "warning.tint" },
  "& .DEBUG .log-level, & .TRACE .log-level": {
    color: "text.secondary",
    fontWeight: 500,
  },
  "& .DEBUG .log-message, & .TRACE .log-message, & .raw .log-message": {
    color: "text.secondary",
  },
  "& .log-row.selected": { bgcolor: "action.selected" },
  "& .log-row.current": { boxShadow: "inset 0 0 0 1px", color: "inherit" },
  "& .log-scrollbar": {
    position: "absolute",
    top: 3,
    bottom: 3,
    right: 2,
    width: 12,
    opacity: 0,
    transition: "opacity .25s",
    touchAction: "none",
  },
  "&:hover .log-scrollbar, & .log-scrollbar.active, & .log-scrollbar.dragging":
    {
      opacity: 1,
    },
  "& .log-thumb": {
    position: "absolute",
    top: 0,
    right: 3,
    width: 5,
    borderRadius: 999,
    bgcolor: "text.disabled",
    transition: "width .12s, right .12s",
  },
  "& .log-scrollbar:hover .log-thumb, & .log-scrollbar.dragging .log-thumb": {
    width: 8,
    right: 2,
    bgcolor: "text.secondary",
  },
  "& .log-empty": {
    position: "absolute",
    inset: 0,
    display: "grid",
    placeItems: "center",
    color: "text.secondary",
    fontSize: 13,
    pointerEvents: "none",
  },
  "& .log-new": {
    position: "absolute",
    left: "50%",
    bottom: 12,
    transform: "translateX(-50%)",
    borderRadius: 999,
  },
  "@container (max-width: 640px)": {
    "& .log-crate": { display: "none" },
    "& .log-details": { pl: 3 },
  },
} as const;
