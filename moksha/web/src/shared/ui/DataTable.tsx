import {
  Box,
  Paper,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from "@mui/material";
import type { CSSObject } from "@mui/material/styles";
import type { MouseEvent, ReactNode } from "react";
import { BOLD_LINE } from "./lines";
import { VISUALLY_HIDDEN } from "./visuallyHidden";

export const NARROW_TABLE = "@container (max-width: 599.95px)";
const NARROW = NARROW_TABLE;

export type DataColumn<Row> = {
  key: string;
  title: string;
  hideTitle?: boolean;
  headerAction?: ReactNode;
  align?: "right";
  fit?: boolean;
  width?: string;
  render: (row: Row) => ReactNode;
  narrow: CSSObject;
};

export const NARROW_INDENT = "48px";

const ROW_HEIGHT = 60;

export function dateColumn<Row>(
  text: (row: Row) => string | null,
): DataColumn<Row> {
  return {
    key: "date",
    title: "Date",
    render: (row) => (
      <Typography component="div" variant="body2" sx={{ whiteSpace: "nowrap" }}>
        {text(row)}
      </Typography>
    ),
    narrow: {
      gridColumn: 1,
      gridRow: 2,
      color: "text.secondary",
      paddingLeft: NARROW_INDENT,
    },
  };
}

function onControl(event: MouseEvent): boolean {
  return (
    event.target instanceof Element &&
    event.target.closest("a, button, summary, [role='button']") !== null
  );
}

export function DataTable<Row>({
  label,
  columns,
  rows,
  rowKey,
  rowTestId,
  rowAction,
  loading,
  empty,
  narrowColumns,
}: {
  label: string;
  columns: DataColumn<Row>[];
  rows: Row[];
  rowKey: (row: Row) => string;
  rowTestId: (row: Row) => string;
  rowAction?: (row: Row) => (() => void) | undefined;
  loading?: { rows: number; label: string; testId: string };
  empty?: { rows: number; note: ReactNode };
  narrowColumns: string;
}) {
  const loadingRows = loading?.rows ?? 0;
  const blankRows =
    rows.length === 0 && loadingRows === 0 ? (empty?.rows ?? 0) : 0;
  const fixed = columns.some((column) => column.width !== undefined);
  return (
    <Box sx={{ containerType: "inline-size", position: "relative" }}>
      {loading !== undefined && loading.rows > 0 && (
        <Typography
          role="status"
          data-testid={loading.testId}
          sx={VISUALLY_HIDDEN}
        >
          {loading.label}
        </Typography>
      )}
      <TableContainer component={Paper} variant="outlined">
        <Table
          size="small"
          aria-label={label}
          sx={{
            tableLayout: fixed ? "fixed" : undefined,
            "& td, & th": { px: 2, py: 1 },
            "& tbody tr": { height: ROW_HEIGHT },
            "& tbody tr:last-of-type td": { borderBottom: 0 },
            [NARROW]: {
              display: "block",
              "& thead": VISUALLY_HIDDEN,
              "& tbody": { display: "block" },
              "& tbody tr": {
                display: "grid",
                gridTemplateColumns: narrowColumns,
                alignItems: "center",
                columnGap: 1.5,
                rowGap: 0.25,
                height: "auto",
                px: 2,
                py: 1.5,
                borderBottom: `${BOLD_LINE}px solid`,
                borderColor: "divider",
              },
              "& tbody tr:last-of-type": { borderBottom: 0 },
              "& td": { display: "block", p: 0, border: 0 },
              "& td:empty": { display: "none" },
              "& tbody tr[data-blank]": { minHeight: ROW_HEIGHT },
            },
          }}
        >
          <TableHead>
            <TableRow>
              {columns.map((column) => (
                <TableCell
                  key={column.key}
                  align={column.align}
                  sx={{
                    whiteSpace: "nowrap",
                    width: column.width ?? (column.fit ? "1%" : undefined),
                  }}
                >
                  {column.hideTitle ? (
                    <span style={VISUALLY_HIDDEN}>{column.title}</span>
                  ) : (
                    column.title
                  )}
                  {column.headerAction !== undefined && (
                    <Box component="span" sx={{ [NARROW]: { display: "none" } }}>
                      {column.headerAction}
                    </Box>
                  )}
                </TableCell>
              ))}
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map((row) => {
              const action = rowAction?.(row);
              return (
                <TableRow
                  key={rowKey(row)}
                  data-testid={rowTestId(row)}
                  hover={action !== undefined}
                  onClick={
                    action &&
                    ((event: MouseEvent) => {
                      if (!onControl(event)) action();
                    })
                  }
                  sx={{ cursor: action ? "pointer" : undefined }}
                >
                  {columns.map((column) => (
                    <TableCell
                      key={column.key}
                      align={column.align}
                      sx={{
                        fontVariantNumeric: "tabular-nums",
                        [NARROW]: column.narrow,
                      }}
                    >
                      {column.render(row)}
                    </TableCell>
                  ))}
                </TableRow>
              );
            })}
            {Array.from({ length: loadingRows }, (_, index) => (
              <TableRow key={`loading-${index}`} aria-hidden>
                {columns.map((column) => (
                  <TableCell key={column.key} sx={{ [NARROW]: column.narrow }}>
                    {!column.fit && (
                      <Skeleton
                        variant="text"
                        sx={{
                          maxWidth: 120,
                          ml: column.align === "right" ? "auto" : undefined,
                        }}
                      />
                    )}
                  </TableCell>
                ))}
              </TableRow>
            ))}
            {Array.from({ length: blankRows }, (_, index) => (
              <TableRow key={`blank-${index}`} aria-hidden data-blank>
                {columns.map((column) => (
                  <TableCell key={column.key} />
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      {empty !== undefined && blankRows > 0 && (
        <Typography
          variant="body2"
          color="text.secondary"
          sx={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: 0,
            height: blankRows * ROW_HEIGHT,
            display: "grid",
            placeItems: "center",
            textAlign: "center",
            px: 2,
            [NARROW]: { top: 0, height: "auto" },
          }}
        >
          {empty.note}
        </Typography>
      )}
    </Box>
  );
}
