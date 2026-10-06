export function writeClipboard(content: string): Promise<void> {
  if (navigator.clipboard?.writeText != null) {
    return navigator.clipboard.writeText(content).catch((error: unknown) => {
      if (copyThroughSelection(content)) return;
      throw error;
    });
  }
  if (copyThroughSelection(content)) {
    return Promise.resolve();
  }
  return Promise.reject(
    new Error("This browser offers no way to write the clipboard"),
  );
}

function copyThroughSelection(content: string): boolean {
  const area = document.createElement("textarea");
  area.value = content;
  area.readOnly = true;
  area.contentEditable = "true";
  area.style.position = "fixed";
  area.style.top = "0";
  area.style.left = "-9999px";
  area.style.opacity = "0";
  document.body.append(area);
  try {
    const range = document.createRange();
    range.selectNodeContents(area);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    area.setSelectionRange(0, content.length);
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
    window.getSelection()?.removeAllRanges();
  }
}
