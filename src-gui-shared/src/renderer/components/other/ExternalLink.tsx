import Link from "@mui/material/Link";
import { openExternalUrl } from "#host/host.ts";
import { useSnackbar } from "notistack";

export default function ExternalLink({
  children,
  href,
}: {
  children: React.ReactNode;
  href: string;
}) {
  const { enqueueSnackbar } = useSnackbar();

  function openLink(): void {
    openExternalUrl(href).catch((error: unknown) => {
      enqueueSnackbar(
        `Could not open ${href}: ${error instanceof Error ? error.message : String(error)}`,
        { variant: "error" },
      );
    });
  }

  return (
    <Link style={{ cursor: "pointer" }} onClick={openLink}>
      {children}
    </Link>
  );
}
