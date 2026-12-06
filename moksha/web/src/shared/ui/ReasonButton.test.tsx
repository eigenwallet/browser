// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ReasonButton from "./ReasonButton";

let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
});
afterEach(() => {
  container.remove();
  vi.unstubAllGlobals();
});

it("keeps the focus and names the reason when it becomes disabled", async () => {
  const onClick = vi.fn();
  const root = createRoot(container);
  const block = (reason: string | null) =>
    act(async () =>
      root.render(
        <ReasonButton disabledReason={reason} onClick={onClick}>
          Reset
        </ReasonButton>,
      ),
    );
  await block(null);
  const button = container.querySelector("button")!;
  try {
    expect(button.hasAttribute("aria-disabled")).toBe(false);
    expect(button.hasAttribute("aria-describedby")).toBe(false);
    await act(async () => button.focus());
    await act(async () => button.click());
    expect(onClick).toHaveBeenCalledOnce();

    await block("Already the default");
    expect(container.querySelector("button")).toBe(button);
    expect(document.activeElement).toBe(button);
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.classList.contains("Mui-disabled")).toBe(true);
    const reason = document.getElementById(
      button.getAttribute("aria-describedby")!,
    );
    expect(reason?.textContent).toBe("Already the default");
    await act(async () => button.click());
    expect(onClick).toHaveBeenCalledOnce();

    await block(null);
    expect(button.hasAttribute("aria-disabled")).toBe(false);
    expect(button.hasAttribute("aria-describedby")).toBe(false);
  } finally {
    await act(async () => root.unmount());
  }
});

it("does not submit its form while busy", async () => {
  const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <form onSubmit={onSubmit}>
        <ReasonButton type="submit" busy>
          Save
        </ReasonButton>
      </form>,
    ),
  );
  try {
    await act(async () => container.querySelector("button")!.click());
    expect(onSubmit).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});

function pressEnterIn(input: HTMLInputElement) {
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  const form = input.form!;
  const button = form.querySelector<HTMLButtonElement>(
    'button:not([type]), button[type="submit"]',
  );
  if (button === null) return form.requestSubmit();
  if (!button.disabled) button.click();
}

it.each([
  ["busy", { busy: true }],
  ["blocked", { disabledReason: "Enter an address first" }],
])(
  "does not submit its form on Enter in a text field while %s",
  async (_, props) => {
    const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
    const root = createRoot(container);
    await act(async () =>
      root.render(
        <form onSubmit={onSubmit}>
          <input type="text" defaultValue="x" />
          <ReasonButton type="submit" {...props}>
            Send
          </ReasonButton>
        </form>,
      ),
    );
    try {
      await act(async () => pressEnterIn(container.querySelector("input")!));
      expect(onSubmit).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
    }
  },
);

it("keeps a click on it from the row around it while it cannot act", async () => {
  const onRow = vi.fn();
  const root = createRoot(container);
  const render = (reason: string | null) =>
    act(async () =>
      root.render(
        <div onClick={onRow}>
          <ReasonButton disabledReason={reason}>Open</ReasonButton>
        </div>,
      ),
    );
  await render("Already open");
  const button = container.querySelector("button")!;
  try {
    await act(async () => button.parentElement!.click());
    await act(async () => button.click());
    expect(onRow).not.toHaveBeenCalled();

    await render(null);
    await act(async () => button.click());
    expect(onRow).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
  }
});

it("adds its reason to the caller's description", async () => {
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <>
        <span id="hint">Opens a new tab</span>
        <ReasonButton aria-describedby="hint" disabledReason="Already open">
          Open
        </ReasonButton>
      </>,
    ),
  );
  try {
    const button = container.querySelector("button")!;
    const ids = button.getAttribute("aria-describedby")!.split(" ");
    expect(ids[0]).toBe("hint");
    expect(document.getElementById(ids[1])?.textContent).toBe("Already open");
    expect(button.parentElement!.hasAttribute("aria-label")).toBe(false);
  } finally {
    await act(async () => root.unmount());
  }
});
