// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useRowDetails } from "./useRowDetails";

let container: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function Table({ rows }: { rows: string[] }) {
  const { show, details } = useRowDetails(rows, (row) => row);
  return (
    <>
      {rows.map((row) => (
        <button key={row} onClick={() => show(row)}>
          {row}
        </button>
      ))}
      <output>{details?.open === true ? details.row : "none"}</output>
    </>
  );
}

const shown = () => container.querySelector("output")?.textContent;

it("does not open the details again when a row that left comes back", () => {
  act(() => root.render(<Table rows={["a", "b"]} />));
  act(() => container.querySelector("button")?.click());
  expect(shown()).toBe("a");

  act(() => root.render(<Table rows={["b"]} />));
  expect(shown()).toBe("none");

  act(() => root.render(<Table rows={["a", "b"]} />));
  expect(shown()).toBe("none");
});
