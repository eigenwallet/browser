import { ArrowOutward } from "@mui/icons-material";
import { IconButton, Tooltip } from "@mui/material";

export default function ExplorerButton({
  url,
  name,
  testId,
}: {
  url: string;
  name: string;
  testId: string;
}) {
  return (
    <Tooltip title="Open in block explorer">
      <IconButton
        component="a"
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        size="small"
        aria-label={`Open in block explorer: ${name}`}
        data-testid={testId}
        sx={{ color: "text.secondary" }}
      >
        <ArrowOutward fontSize="small" />
      </IconButton>
    </Tooltip>
  );
}
