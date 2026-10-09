import { Box, Typography } from "@mui/material";

export default function ExpandableErrorDetails({
  error,
}: {
  error: string;
}) {
  return (
    <Box component="details" sx={{ mt: 0.5 }}>
      <Typography
        component="summary"
        variant="body2"
        sx={{
          width: "fit-content",
          cursor: "pointer",
          "&:focus-visible": {
            outline: "2px solid",
            outlineColor: "currentColor",
            outlineOffset: 2,
            borderRadius: 0.5,
          },
        }}
      >
        Technical details
      </Typography>
      <Typography
        component="div"
        variant="body2"
        sx={{ mt: 1, overflowWrap: "anywhere" }}
      >
        {error}
      </Typography>
    </Box>
  );
}
