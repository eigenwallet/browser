function downloadDocument(): Document {
  if (import.meta.env.VITE_EXTENSION_BROWSER !== "firefox") return document;
  const { browser } = globalThis as {
    browser?: { extension?: { getBackgroundPage?: () => Window | null } };
  };
  const background = browser?.extension?.getBackgroundPage?.()?.document;
  return background?.body ? background : document;
}

export function downloadBlob(blob: Blob, filename: string): void {
  const host = downloadDocument();
  const view = host.defaultView ?? globalThis;
  const link = host.createElement("a");
  const url = view.URL.createObjectURL(blob);
  try {
    link.href = url;
    link.download = filename;
    host.body.appendChild(link);
    link.click();
    view.setTimeout(() => view.URL.revokeObjectURL(url), 60_000);
  } catch (error) {
    view.URL.revokeObjectURL(url);
    throw error;
  } finally {
    link.remove();
  }
}
