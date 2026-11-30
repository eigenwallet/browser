import { Box } from "@mui/material";

const GROUP_LENGTH = 4;

export default function GroupedAddress({ address }: { address: string }) {
  const groups = Array.from(
    { length: Math.ceil(address.length / GROUP_LENGTH) },
    (_, index) =>
      address.slice(index * GROUP_LENGTH, (index + 1) * GROUP_LENGTH),
  );

  return groups.map((group, index) => (
    <Box
      key={index}
      component="span"
      sx={{
        opacity: index % 2 === 0 ? 1 : 0.55,
        mr: index < groups.length - 1 ? "0.4ch" : 0,
      }}
    >
      {group}
    </Box>
  ));
}
