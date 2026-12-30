interface FileLink {
  fileUrl: string;
  name: string;
}

export function isFileLink(value: unknown): value is FileLink {
  return typeof value === "object" && value !== null && "fileUrl" in value;
}

export function packFile(value: unknown): unknown {
  if (
    import.meta.env.VITE_EXTENSION_BROWSER !== "chrome" ||
    !(value instanceof File)
  )
    return value;
  return {
    fileUrl: URL.createObjectURL(value),
    name: value.name,
  } satisfies FileLink;
}

export function releaseFile(value: unknown): void {
  if (isFileLink(value)) URL.revokeObjectURL(value.fileUrl);
}

export async function unpackFile(value: unknown): Promise<unknown> {
  if (!isFileLink(value)) return value;
  const blob = await (await fetch(value.fileUrl)).blob();
  return new File([blob], value.name, { type: blob.type });
}
