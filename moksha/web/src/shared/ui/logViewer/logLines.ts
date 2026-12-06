import type { CliLog } from "gui-shared/models";
import type { HashedLog } from "gui-shared/store";
import { parseJsLog, type JsLogContext } from "@/engine-client/jsLog";

export type Level = CliLog["level"];
export type LogSourceKind = "engine" | "js" | "raw";
export type SourceFilter = "all" | "engine" | "js";

export const LEVELS: readonly Level[] = [
  "ERROR",
  "WARN",
  "INFO",
  "DEBUG",
  "TRACE",
];
export const LEVEL_LABEL: Record<Level, string> = {
  ERROR: "ERR",
  WARN: "WRN",
  INFO: "INF",
  DEBUG: "DBG",
  TRACE: "TRC",
};

export interface LogLine {
  hash: string;
  source: LogSourceKind;
  jsContext?: JsLogContext;
  level: Level | null;
  timestamp: string | null;
  target: string;
  message: string;
  fields: [string, string][];
  spans: string;
  haystack: string;
  order: number;
}

type LineData = Omit<LogLine, "order">;

export interface LogRow {
  head: LogLine;
  lines: LogLine[];
}

export interface LogFilter {
  query: string;
  levels: ReadonlySet<Level>;
  source: SourceFilter;
  foldRepeats: boolean;
}

export interface LogView {
  rows: LogRow[];
  counts: Record<Level, number>;
}

const lines = new WeakMap<HashedLog, LogLine>();
let nextOrder = 0;

export function toLogLine(entry: HashedLog): LogLine {
  const cached = lines.get(entry);
  if (cached !== undefined) return cached;
  const line = { ...convert(entry), order: nextOrder++ };
  lines.set(entry, line);
  return line;
}

function convert({ log, hash }: HashedLog): LineData {
  if (typeof log === "string") {
    const jsLog = parseJsLog(log);
    if (jsLog !== null) {
      const fields: [string, string][] = jsLog.stack
        ? [["stack", jsLog.stack]]
        : [];
      const line: LineData = {
        hash,
        source: "js",
        jsContext: jsLog.context,
        level: jsLog.level,
        timestamp: jsLog.timestamp,
        target: `js:${jsLog.context}`,
        message: jsLog.message,
        fields,
        spans: "",
        haystack: "",
      };
      line.haystack = lineText(line).toLowerCase();
      return line;
    }
    return {
      hash,
      source: "raw",
      level: null,
      timestamp: null,
      target: "",
      message: log,
      fields: [],
      spans: "",
      haystack: log.toLowerCase(),
    };
  }
  const fields = Object.entries(log.fields)
    .filter(([key]) => key !== "message")
    .map(([key, value]): [string, string] => [key, valueText(value)]);
  const spans = (log.spans ?? [])
    .map(({ name, ...span }) => {
      const pairs = Object.entries(span)
        .map(([key, value]) => `${key}=${valueText(value)}`)
        .join(" ");
      return pairs === "" ? name : `${name}{${pairs}}`;
    })
    .join(":");
  const line: LineData = {
    hash,
    source: "engine",
    level: log.level,
    timestamp: log.timestamp,
    target: log.target ?? "",
    message: log.fields.message,
    fields,
    spans,
    haystack: "",
  };
  line.haystack = lineText(line).toLowerCase();
  return line;
}

function valueText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

export function lineText(line: LineData): string {
  if (line.level === null) return line.message;
  if (line.source === "js") {
    const stack = line.fields.find(([key]) => key === "stack")?.[1];
    const head = `${line.timestamp} ${line.level.padStart(5)} [${line.target}] ${line.message}`;
    return stack ? `${head}\n${stack}` : head;
  }
  const spans = line.spans === "" ? "" : `${line.spans}: `;
  const target = line.target === "" ? "" : `${line.target}: `;
  const fields = line.fields.map(([key, value]) => ` ${key}=${value}`).join("");
  return `${line.timestamp} ${line.level.padStart(5)} ${spans}${target}${line.message}${fields}`;
}

export function linesText(lines: LogLine[]): string {
  return lines.map(lineText).join("\n");
}

export function viewLines(all: LogLine[], filter: LogFilter): LogView {
  const counts: Record<Level, number> = {
    ERROR: 0,
    WARN: 0,
    INFO: 0,
    DEBUG: 0,
    TRACE: 0,
  };
  const rows: LogRow[] = [];
  let previous: LogRow | null = null;
  for (const line of all) {
    if (filter.source === "engine" && line.source === "js") continue;
    if (filter.source === "js" && line.source !== "js") continue;
    if (filter.query !== "" && !line.haystack.includes(filter.query)) continue;
    if (line.level !== null) {
      counts[line.level]++;
      if (!filter.levels.has(line.level)) continue;
    }
    if (
      filter.foldRepeats &&
      previous !== null &&
      repeats(previous.head, line)
    ) {
      previous.lines.push(line);
      continue;
    }
    previous = { head: line, lines: [line] };
    rows.push(previous);
  }
  return { rows, counts };
}

export function firstAtOrAfter(rows: LogRow[], order: number): number {
  let low = 0;
  let high = rows.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (rows[middle].head.order < order) low = middle + 1;
    else high = middle;
  }
  return low;
}

function repeats(head: LogLine, line: LogLine): boolean {
  return (
    head.level !== null &&
    head.source === line.source &&
    head.level === line.level &&
    head.target === line.target &&
    head.message === line.message
  );
}
