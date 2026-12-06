import { useState } from "react";

export function useRowDetails<Row>(
  rows: Row[],
  rowKey: (row: Row) => string,
): {
  show: (row: Row) => void;
  details: { row: Row; open: boolean; onClose: () => void } | undefined;
} {
  const [shown, setShown] = useState<{ key: string; open: boolean } | null>(
    null,
  );
  const show = (row: Row) => setShown({ key: rowKey(row), open: true });
  if (shown === null) return { show, details: undefined };

  const row = rows.find((candidate) => rowKey(candidate) === shown.key);
  if (row === undefined) {
    setShown(null);
    return { show, details: undefined };
  }
  return {
    show,
    details: {
      row,
      open: shown.open,
      onClose: () => setShown({ ...shown, open: false }),
    },
  };
}
