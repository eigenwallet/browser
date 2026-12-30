// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { writeClipboard } from "./clipboard";

it("selects the fallback text in the focused field and returns focus to Copy", async () => {
  const button = document.createElement("button");
  const dialog = document.createElement("dialog");
  dialog.append(button);
  document.body.append(dialog);
  button.focus();
  const writeText = vi.fn().mockRejectedValue(new Error("denied"));
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  let copied = "";
  const copy = vi.fn(() => {
    const field = document.activeElement;
    if (field instanceof HTMLTextAreaElement && dialog.contains(field)) {
      copied = field.value.slice(field.selectionStart, field.selectionEnd);
    }
    return true;
  });
  Object.defineProperty(document, "execCommand", {
    configurable: true,
    value: copy,
  });
  try {
    await writeClipboard("deposit address");
    expect(writeText).toHaveBeenCalledWith("deposit address");
    expect(copy).toHaveBeenCalledWith("copy");
    expect(copied).toBe("deposit address");
    expect(document.activeElement).toBe(button);
    expect(document.querySelector("textarea")).toBeNull();

    dialog.addEventListener("focusin", () => button.focus(), { once: true });
    await expect(writeClipboard("other address")).rejects.toThrow("denied");
    expect(copy).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(button);
    expect(document.querySelector("textarea")).toBeNull();
  } finally {
    Reflect.deleteProperty(document, "execCommand");
    vi.unstubAllGlobals();
    dialog.remove();
  }
});

it("does not copy stale text when an earlier write rejects", async () => {
  let reject!: (error: Error) => void;
  const first = new Promise<void>((_, fail) => {
    reject = fail;
  });
  const writeText = vi.fn().mockReturnValueOnce(first).mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const copy = vi.fn(() => true);
  Object.defineProperty(document, "execCommand", {
    configurable: true,
    value: copy,
  });
  try {
    const pending = writeClipboard("old address");
    await writeClipboard("new address");
    reject(new Error("late rejection"));
    await expect(pending).rejects.toThrow("late rejection");
    expect(copy).not.toHaveBeenCalled();
  } finally {
    Reflect.deleteProperty(document, "execCommand");
    vi.unstubAllGlobals();
  }
});
