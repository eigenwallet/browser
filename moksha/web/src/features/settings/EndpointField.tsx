import { CheckCircleOutline, HighlightOff } from "@mui/icons-material";
import { CircularProgress, Tooltip } from "@mui/material";
import {
  type EndpointKind,
  type EndpointProbe,
  endpointLineProbes,
} from "@/shared/lib/endpoints";
import UrlLinesField from "./UrlLinesField";

export default function EndpointField({
  kind,
  label,
  value,
  probes,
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
  probes: Record<string, EndpointProbe>;
  onChange: (value: string) => void;
  helperText: string;
  placeholder?: string;
  minRows?: number;
  testId: string;
  datalistId?: string;
}) {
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
