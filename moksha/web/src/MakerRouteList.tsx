import { Box, Typography } from "@mui/material";
import type { KnownMaker } from "./browserTakerSlice";

export default function MakerRouteList({
  maker,
}: {
  maker: KnownMaker | undefined;
}) {
  if (maker?.addresses == null) return null;

  return (
    <Box data-testid="maker-relay-routes">
      <Typography variant="caption" color="text.secondary">
        All {maker.addresses.length} relay routes are added to the swarm:
      </Typography>
      {maker.addresses.map((address, index) => (
        <Box key={address} sx={{ mt: 0.75 }}>
          <Typography variant="caption" color="text.secondary">
            Relay {index + 1}
          </Typography>
          <Typography
            data-testid={`maker-relay-route-${index + 1}`}
            component="div"
            variant="caption"
            sx={{ fontFamily: "monospace", wordBreak: "break-all" }}
          >
            {address}
          </Typography>
        </Box>
      ))}
    </Box>
  );
}
