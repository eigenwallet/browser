// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DataTable, type DataColumn } from "./DataTable";

type Row = { id: string; amount: number; details: boolean };

const ROWS: Row[] = [
  { id: "a", amount: 1, details: true },
  { id: "b", amount: 2, details: false },
];

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function render(open = vi.fn(), loadingRows?: number) {
  const columns: DataColumn<Row>[] = [
    { key: "id", title: "Name", render: (row) => row.id, narrow: {} },
    {
      key: "amount",
      title: "Amount",
      align: "right",
      render: (row) => `${row.amount} sats`,
      narrow: {},
    },
    {
      key: "details",
      title: "Details",
      hideTitle: true,
      fit: true,
      render: (row) =>
        row.details && (
          <button
            data-testid={`details-${row.id}`}
            onClick={() => open(row.id)}
          >
            <svg />
            View details
          </button>
        ),
      narrow: {},
    },
  ];
  await act(async () =>
    root.render(
      <DataTable
        label="Test rows"
        columns={columns}
        rows={ROWS}
        rowKey={(row) => row.id}
        rowTestId={(row) => `row-${row.id}`}
        rowAction={(row) => (row.details ? () => open(row.id) : undefined)}
        loading={
          loadingRows === undefined
            ? undefined
            : { rows: loadingRows, label: "Loading rows", testId: "loading" }
        }
        narrowColumns="1fr auto"
      />,
    ),
  );
  return open;
}

const byTestId = (id: string) =>
  container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
const click = (element: HTMLElement) => act(async () => element.click());

it("names the table and its columns, and keeps a hidden title for screen readers", async () => {
  await render();
  expect(container.querySelector("table")?.getAttribute("aria-label")).toBe(
    "Test rows",
  );
  const titles = [...container.querySelectorAll("th")];
  expect(titles.map((title) => title.textContent)).toEqual([
    "Name",
    "Amount",
    "Details",
  ]);
  expect(titles[0].querySelector("span")).toBeNull();
  expect(titles[2].querySelector("span")?.style.position).toBe("absolute");
});

it("draws a row per record with the cells of its columns, in order", async () => {
  await render();
  expect(
    [...container.querySelectorAll("tbody tr")].map((row) =>
      row.getAttribute("data-testid"),
    ),
  ).toEqual(["row-a", "row-b"]);
  expect(
    [...byTestId("row-a").querySelectorAll("td")].map(
      (cell) => cell.textContent,
    ),
  ).toEqual(["a", "1 sats", "View details"]);
  expect(
    [...byTestId("row-b").querySelectorAll("td")].map(
      (cell) => cell.textContent,
    ),
  ).toEqual(["b", "2 sats", ""]);
});

it("does the action of a row on a click on the row, once", async () => {
  const open = await render();
  await click(byTestId("row-a").querySelector("td")!);
  expect(open).toHaveBeenCalledOnce();
  expect(open).toHaveBeenCalledWith("a");
});

it("does only the action of a button in a row, not that of the row too", async () => {
  const open = await render();
  const button = byTestId("details-a");
  expect(button.textContent).toBe("View details");
  await act(async () =>
    button
      .querySelector("svg")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true })),
  );
  expect(open).toHaveBeenCalledOnce();
  expect(open).toHaveBeenCalledWith("a");
});

it("does nothing on a click on a row without an action", async () => {
  const open = await render();
  await click(byTestId("row-b").querySelector("td")!);
  expect(open).not.toHaveBeenCalled();
  expect(byTestId("row-b").className).not.toContain("MuiTableRow-hover");
  expect(byTestId("row-a").className).toContain("MuiTableRow-hover");
});

it("says nothing to a screen reader while no rows load", async () => {
  await render(vi.fn(), 0);
  expect(container.querySelector('[role="status"]')).toBeNull();
  expect(container.querySelectorAll("tbody tr")).toHaveLength(2);
});

it("adds hidden skeleton rows after the rows while more load, with no skeleton in a column of buttons", async () => {
  await render(vi.fn(), 3);
  expect(byTestId("loading").getAttribute("role")).toBe("status");
  expect(byTestId("loading").textContent).toBe("Loading rows");
  const rows = [...container.querySelectorAll("tbody tr")];
  expect(rows).toHaveLength(5);
  expect(
    rows.slice(0, 2).map((row) => row.getAttribute("data-testid")),
  ).toEqual(["row-a", "row-b"]);
  for (const row of rows.slice(2)) {
    expect(row.getAttribute("aria-hidden")).toBe("true");
    const cells = [...row.querySelectorAll("td")];
    expect(
      cells.map((cell) => cell.querySelector(".MuiSkeleton-root") !== null),
    ).toEqual([true, true, false]);
  }
});

it("keeps the given column widths whatever the cells hold", async () => {
  const columns: DataColumn<Row>[] = [
    { key: "id", title: "Name", render: (row) => row.id, narrow: {} },
    {
      key: "amount",
      title: "Amount",
      width: "25%",
      render: (row) => `${row.amount} sats`,
      narrow: {},
    },
  ];
  await act(async () =>
    root.render(
      <DataTable
        label="Fixed rows"
        columns={columns}
        rows={ROWS}
        rowKey={(row) => row.id}
        rowTestId={(row) => `row-${row.id}`}
        narrowColumns="1fr"
      />,
    ),
  );
  const table = container.querySelector("table")!;
  expect(getComputedStyle(table).tableLayout).toBe("fixed");
  const heads = [...container.querySelectorAll("th")];
  expect(heads.map((head) => getComputedStyle(head).width)).toEqual([
    "",
    "25%",
  ]);
});

it("lays a table without column widths out by its content", async () => {
  await render();
  expect(
    getComputedStyle(container.querySelector("table")!).tableLayout,
  ).not.toBe("fixed");
});

it("puts a column's header action in its head cell", async () => {
  const columns: DataColumn<Row>[] = [
    { key: "id", title: "Name", render: (row) => row.id, narrow: {} },
    {
      key: "add",
      title: "Add",
      hideTitle: true,
      headerAction: <button data-testid="add-row">Add</button>,
      render: () => null,
      narrow: {},
    },
  ];
  await act(async () =>
    root.render(
      <DataTable
        label="Rows with an action"
        columns={columns}
        rows={ROWS}
        rowKey={(row) => row.id}
        rowTestId={(row) => `row-${row.id}`}
        narrowColumns="1fr"
      />,
    ),
  );
  const heads = [...container.querySelectorAll("th")];
  expect(heads[1].querySelector('[data-testid="add-row"]')).not.toBeNull();
  expect(heads[0].querySelector("button")).toBeNull();
});

it("hides its head only visually below 600 px of its own width", async () => {
  await render();
  const css = [...document.querySelectorAll("style")]
    .map((style) => style.textContent)
    .join("\n");
  const table = container.querySelector("table")!;
  const narrow = [
    ...css.matchAll(/@container \(max-width: ?599\.95px\)\s*\{([^@]*)\}/g),
  ]
    .map((match) => match[1])
    .filter((rules) =>
      [...table.classList].some((name) => rules.includes(`.${name}`)),
    )
    .join("\n");
  expect(narrow).toMatch(/thead\s*\{[^}]*clip:\s*rect\(0 0 0 0\)/);
  expect(narrow).not.toMatch(/thead\s*\{[^}]*display:\s*none/);
  expect(css).not.toContain("@media (max-width: 599.95px)");
});
