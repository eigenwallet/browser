import { CheckCircleOutline, HighlightOff } from "@mui/icons-material";
import { CircularProgress, Tooltip } from "@mui/material";
import { useAppDispatch } from "gui-shared/store";
import { useEffect } from "react";
import {
  endpointProbeFinished,
  endpointProbeStarted,
} from "./browserTakerSlice";
import {
  ENDPOINT_PROBE_DEBOUNCE_MS,
  type EndpointKind,
  type EndpointProbe,
  endpointLineProbes,
  endpointProbeKey,
  endpointUrls,
  probeEndpoint,
} from "./endpoints";
import { useBrowserSelector } from "./store";
import UrlLinesField from "./UrlLinesField";

export default function EndpointField({
  kind,
  label,
  value,
  onChange,
  helperText,
  placeholder,
  minRows = 2,
  testId,
  datalistId,
}: {
  kind: EndpointKind;
  label: string;
  value: string;
  onChange: (value: string) => void;
  helperText: string;
  placeholder?: string;
  minRows?: number;
  testId: string;
  datalistId?: string;
}) {
  const dispatch = useAppDispatch();
  const probes = useBrowserSelector(
    (state) => state.browserTaker.endpointProbes,
  );
  const unasked = endpointUrls(value)
    .filter((url) => probes[endpointProbeKey(kind, url)] == null)
    .join("\n");

  useEffect(() => {
    if (unasked === "") return;

    const timer = setTimeout(() => {
      for (const url of unasked.split("\n")) {
        dispatch(endpointProbeStarted({ kind, url }));
        probeEndpoint(kind, url).then(
          () => dispatch(endpointProbeFinished({ kind, url, error: null })),
          (error: unknown) =>
            dispatch(
              endpointProbeFinished({
                kind,
                url,
                error: error instanceof Error ? error.message : String(error),
              }),
            ),
        );
      }
    }, ENDPOINT_PROBE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [dispatch, kind, unasked]);

  return (
    <UrlLinesField
      label={label}
      placeholder={placeholder}
      minRows={minRows}
      value={value}
      onChange={onChange}
      helperText={helperText}
      testId={testId}
      datalistId={datalistId}
      statuses={endpointLineProbes(kind, value, probes).map((probe, index) => (
        <ProbeIcon key={index} probe={probe} />
      ))}
    />
  );
}

function ProbeIcon({ probe }: { probe: EndpointProbe | null }) {
  switch (probe?.type) {
    case undefined:
      return null;
    case "checking":
      return <CircularProgress size={14} color="inherit" />;
    case "reachable":
      return (
        <Tooltip title="Reachable">
          <CheckCircleOutline fontSize="small" color="success" />
        </Tooltip>
      );
    case "unreachable":
      return (
        <Tooltip title={`Unreachable: ${probe.error}`}>
          <HighlightOff fontSize="small" color="error" />
        </Tooltip>
      );
  }
}
