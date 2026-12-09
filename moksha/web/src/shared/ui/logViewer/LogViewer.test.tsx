// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ThemeProvider } from "@mui/material/styles";
import { SnackbarProvider } from "notistack";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CliLog } from "gui-shared/models";
import type { HashedLog } from "gui-shared/store";
import { Theme } from "gui-shared/components";
import { browserThemes } from "@/app/theme";
import LogViewer from "./LogViewer";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

let second = 0;
function engineLine(level: CliLog["level"], message: string): HashedLog {
  second += 1;
  return {
    hash: `${level}-${message}`,
    log: {
      timestamp: `2026-12-03T10:00:${String(second).padStart(2, "0")}Z`,
      level,
      target: "swap",
      fields: { message },
    },
  };
}

function jsLine(message: string): HashedLog {
  const log = JSON.stringify({
    source: "js",
    context: "ui",
    level: "WARN",
    timestamp: "2026-12-03T10:01:00Z",
    message,
  });
  return { hash: log, log };
}

const LOGS: HashedLog[] = [
  engineLine("ERROR", "first error"),
  engineLine("ERROR", "second error"),
  engineLine("WARN", "first warning"),
  engineLine("WARN", "second warning"),
  jsLine("a script warning"),
  engineLine("INFO", "information"),
  engineLine("DEBUG", "details"),
  engineLine("TRACE", "more details"),
];

async function show(heading?: string, logs = LOGS) {
  await act(async () =>
    root.render(
      <ThemeProvider theme={browserThemes[Theme.Dark]}>
        <SnackbarProvider>
          <LogViewer
            logs={logs}
            label="Log"
            heading={heading === undefined ? undefined : <h2>{heading}</h2>}
            fileName="log"
            height="600px"
          />
        </SnackbarProvider>
      </ThemeProvider>,
    ),
  );
}

const byTestId = (id: string) =>
  document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

const shownLines = () =>
  [...container.querySelectorAll("button")]
    .map((button) => button.textContent)
    .find((text) => text?.startsWith("Copy "));

async function press(element: HTMLElement | null) {
  await act(async () => element!.click());
}

async function closeMenu() {
  await act(async () =>
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ),
  );
  for (
    let wait = 0;
    wait < 20 && document.querySelector('[role="menu"]') !== null;
    wait += 1
  )
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(document.querySelector('[role="menu"]')).toBeNull();
}

it("shows every level at first, with the counts of the problems on the button", async () => {
  await show();
  const levels = byTestId("log-levels")!;
  expect(levels.textContent).toBe("All levels23");
  expect(levels.getAttribute("aria-label")).toBe(
    "Levels: All levels, 2 errors, 3 warnings",
  );
  expect(byTestId("log-level-badge-ERROR")?.textContent).toBe("2");
  expect(byTestId("log-level-badge-WARN")?.textContent).toBe("3");
  expect(shownLines()).toBe("Copy 8 shown lines");

  await press(levels);
  expect(levels.getAttribute("aria-expanded")).toBe("true");
  const items = [...document.querySelectorAll('[role="menuitemcheckbox"]')];
  expect(
    items.map((item) => [item.textContent, item.getAttribute("aria-checked")]),
  ).toEqual([
    ["ERR2", "true"],
    ["WRN3", "true"],
    ["INF1", "true"],
    ["DBG1", "true"],
    ["TRC1", "true"],
  ]);
  expect(items.map((item) => item.getAttribute("aria-label"))).toEqual([
    "Errors, 2 lines",
    "Warnings, 3 lines",
    "Info, 1 line",
    "Debug, 1 line",
    "Trace, 1 line",
  ]);
});

it("toggles a level from the menu, as the chips did", async () => {
  await show();
  await act(async () => byTestId("log-levels")!.focus());
  await press(byTestId("log-levels"));
  await press(byTestId("log-level-TRACE"));
  await press(byTestId("log-level-INFO"));
  await press(byTestId("log-level-DEBUG"));
  expect(byTestId("log-level-INFO")?.getAttribute("aria-checked")).toBe(
    "false",
  );
  expect(byTestId("log-levels")?.textContent).toBe("ERR, WRN23");
  expect(shownLines()).toBe("Copy 5 shown lines");

  await press(byTestId("log-level-TRACE"));
  expect(byTestId("log-levels")?.textContent).toBe("3 levels23");
  await press(byTestId("log-level-INFO"));
  await press(byTestId("log-level-DEBUG"));
  expect(byTestId("log-levels")?.textContent).toBe("All levels23");
  expect(shownLines()).toBe("Copy 8 shown lines");

  await closeMenu();
  expect(byTestId("log-levels")?.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(byTestId("log-levels"));
});

it("shows no badge for a level without lines", async () => {
  await show();
  await press(byTestId("log-origin"));
  await press(byTestId("log-origin-js"));
  expect(byTestId("log-level-badge-ERROR")).toBeNull();
  expect(byTestId("log-level-badge-WARN")?.textContent).toBe("1");
});

it("picks one origin from the menu", async () => {
  await show();
  const origin = byTestId("log-origin")!;
  expect(origin.textContent).toBe("All origins");
  await press(origin);
  expect(
    [...document.querySelectorAll('[role="menuitemradio"]')].map((item) => [
      item.textContent,
      item.getAttribute("aria-checked"),
    ]),
  ).toEqual([
    ["All origins", "true"],
    ["Engine", "false"],
    ["JS", "false"],
  ]);
  expect(
    [...document.querySelectorAll('[role="menuitemradio"]')].map(
      (item) => item.querySelector("svg") !== null,
    ),
  ).toEqual([true, false, false]);
  await press(byTestId("log-origin-engine"));
  expect(origin.textContent).toBe("Engine");
  expect(shownLines()).toBe("Copy 7 shown lines");
});

it("keeps folding repeats and following new lines as options", async () => {
  await show();
  const fold = byTestId("log-fold-repeats")!;
  const follow = byTestId("log-follow")!;
  expect(
    [fold, follow].map((button) => button.getAttribute("aria-pressed")),
  ).toEqual(["true", "true"]);
  await press(fold);
  await press(follow);
  expect(
    [fold, follow].map((button) => button.getAttribute("aria-pressed")),
  ).toEqual(["false", "false"]);
  expect(fold.getAttribute("aria-label")).toBe("Fold repeats");
  expect(follow.getAttribute("aria-label")).toBe("Follow new lines");
});

it("shows a heading in the toolbar only when the page gives one", async () => {
  await show("Log");
  const toolbar = byTestId("log-toolbar")!;
  expect(toolbar.firstElementChild?.textContent).toBe("Log");
  expect(toolbar.contains(byTestId("log-search"))).toBe(true);

  await show();
  expect(byTestId("log-toolbar")?.querySelector("h2")).toBeNull();
});

it("keeps the active option in the page when the list scrolls away from it", async () => {
  const many = Array.from({ length: 400 }, (_, index) =>
    engineLine("INFO", `line ${index}`),
  );
  await show(undefined, many);
  const list = container.querySelector<HTMLElement>('[role="listbox"]')!;
  await act(async () =>
    list.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Home", bubbles: true }),
    ),
  );
  await act(async () => {
    list.scrollTop = 20000;
    list.dispatchEvent(new Event("scroll"));
  });
  expect(list.textContent).toContain("line 399");
  const active = list.getAttribute("aria-activedescendant")!;
  expect(document.getElementById(active)?.textContent).toContain("line 0");
});

it("moves the cursor with Home and End and names it as the active option", async () => {
  await show(undefined, LOGS.slice(0, 3));
  const list = container.querySelector<HTMLElement>('[role="listbox"]')!;
  const key = (name: string) =>
    act(async () =>
      list.dispatchEvent(
        new KeyboardEvent("keydown", { key: name, bubbles: true }),
      ),
    );
  const active = () =>
    document.getElementById(list.getAttribute("aria-activedescendant") ?? "");
  expect(list.hasAttribute("aria-activedescendant")).toBe(false);

  await key("End");
  expect(active()?.textContent).toContain("first warning");
  expect(active()?.getAttribute("aria-selected")).toBe("true");
  expect(active()?.hasAttribute("aria-expanded")).toBe(false);
  expect(active()?.textContent).not.toContain(", expanded");

  await key("Enter");
  expect(active()?.textContent).toContain(", expanded");

  await key("Home");
  expect(active()?.textContent).toContain("first error");
  expect(
    active()?.querySelectorAll('button:not([aria-hidden="true"])'),
  ).toHaveLength(0);
});
