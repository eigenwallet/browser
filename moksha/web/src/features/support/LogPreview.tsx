import { Box, Button, Stack, Typography } from "@mui/material";
import { useEffect, useState } from "react";

const PAGE_BYTES = 8 * 1024;

export default function LogPreview({ file }: { file: File }) {
  const [selection, setSelection] = useState<{ file: File; page: number }>();
  const page = selection?.file === file ? selection.page : undefined;
  const pages = Math.ceil(file.size / PAGE_BYTES);

  return (
    <Box sx={{ minWidth: 0 }}>
      <Button
        size="small"
        aria-expanded={page !== undefined}
        onClick={() =>
          setSelection(page === undefined ? { file, page: 0 } : undefined)
        }
      >
        {page === undefined ? "Preview locally" : "Hide preview"}
      </Button>
      {page !== undefined && (
        <>
          <PreviewPage key={page} file={file} page={page} />
          {pages > 1 && (
            <Stack
              direction="row"
              alignItems="center"
              justifyContent="space-between"
            >
              <Button
                size="small"
                disabled={page === 0}
                onClick={() => setSelection({ file, page: page - 1 })}
              >
                Previous
              </Button>
              <Typography variant="caption" aria-live="polite">
                {page + 1} of {pages}
              </Typography>
              <Button
                size="small"
                disabled={page + 1 >= pages}
                onClick={() => setSelection({ file, page: page + 1 })}
              >
                Next
              </Button>
            </Stack>
          )}
        </>
      )}
    </Box>
  );
}

function PreviewPage({ file, page }: { file: File; page: number }) {
  const [text, setText] = useState<string>();

  useEffect(() => {
    let active = true;
    readPage(file, page).then(
      (value) => {
        if (active) setText(value);
      },
      () => {
        if (active) setText("Could not read this file locally.");
      },
    );
    return () => {
      active = false;
    };
  }, [file, page]);

  return (
    <Box
      component="pre"
      tabIndex={0}
      aria-label="Local log preview"
      sx={{
        m: 0,
        p: 1,
        maxHeight: 200,
        overflow: "auto",
        whiteSpace: "pre-wrap",
        overflowWrap: "anywhere",
        fontSize: 13,
        lineHeight: 1.5,
        bgcolor: "action.hover",
        borderRadius: 1,
      }}
    >
      {text ?? "Reading…"}
    </Box>
  );
}

async function readPage(file: File, page: number) {
  if (!file.size) return "This file is empty.";
  const start = page * PAGE_BYTES;
  const end = Math.min(start + PAGE_BYTES, file.size);
  const bytes = new Uint8Array(await file.slice(start, end).arrayBuffer());
  const unsupported = "Binary files and non-UTF-8 text cannot be previewed.";

  let first = 0;
  while (start && first < 3 && (bytes[first] & 0xc0) === 0x80) first++;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text: string;
  try {
    text = decoder.decode(bytes.subarray(first), { stream: end < file.size });
  } catch {
    return unsupported;
  }
  if (end < file.size && bytes[bytes.length - 1] >= 0x80) {
    const tail = new Uint8Array(await file.slice(end, end + 3).arrayBuffer());
    let count = 0;
    while (count < tail.length && (tail[count] & 0xc0) === 0x80) count++;
    try {
      text += decoder.decode(tail.subarray(0, count));
    } catch {
      return unsupported;
    }
  }
  return text.includes("\0") ? unsupported : text;
}
