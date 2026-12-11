import semver from "semver";
import {
  DEV_ALERT_SEVERITIES,
  type DevAlert,
  type DevAlertSeverity,
} from "@/state/devAlertsSlice";

const READ_INTERVAL_MS = 10 * 60 * 1000;
const READ_TIMEOUT_MS = 30 * 1000;

const MAX_ALERTS = 10;
const MAX_TITLE_LENGTH = 60;
const MAX_BODY_LENGTH = 1000;

export function startDevAlerts(
  url: string,
  version: string,
  loaded: (alerts: DevAlert[]) => void,
): () => void {
  const read = () =>
    void readAlertFile(url, version).then(loaded, (error: unknown) => {
      console.error("Could not read the alert file", error);
    });
  read();
  setInterval(read, READ_INTERVAL_MS);
  return read;
}

async function readAlertFile(url: string, version: string): Promise<DevAlert[]> {
  const response = await fetch(url, {
    cache: "no-store",
    credentials: "omit",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(READ_TIMEOUT_MS),
  });
  if (!response.ok)
    throw new Error(`The alert file answered with status ${response.status}`);
  return parseAlertFile(await response.json(), version, Date.now());
}

export function parseAlertFile(
  file: unknown,
  version: string,
  now: number,
): DevAlert[] {
  if (!Array.isArray(file)) throw new Error("The alert file is not an array");
  if (file.length > MAX_ALERTS)
    throw new Error(`The alert file has more than ${MAX_ALERTS} alerts`);
  const own = validVersion(version, "version of the extension");
  const ids = new Set<number>();
  return file.flatMap((entry, index) => {
    const { alert, min, max, expires } = parseAlert(
      entry,
      `alert ${index + 1}`,
    );
    if (ids.has(alert.id))
      throw new Error(`Two alerts of the alert file have the id ${alert.id}`);
    ids.add(alert.id);
    const shown =
      (min === null || semver.gte(own, min)) &&
      (max === null || semver.lte(own, max)) &&
      (expires === null || now < expires);
    return shown ? [alert] : [];
  });
}

function parseAlert(
  entry: unknown,
  name: string,
): {
  alert: DevAlert;
  min: string | null;
  max: string | null;
  expires: number | null;
} {
  if (entry === null || typeof entry !== "object" || Array.isArray(entry))
    throw new Error(`The ${name} of the alert file is not an object`);
  const {
    id,
    severity,
    title,
    body,
    advise_against_starting_swaps,
    show_in_popup,
    min_version,
    max_version,
    expires_at,
  } = entry as Record<string, unknown>;
  if (!Number.isSafeInteger(id))
    throw new Error(`The ${name} has no integer id`);
  if (!DEV_ALERT_SEVERITIES.includes(severity as DevAlertSeverity))
    throw new Error(`The ${name} has an unknown severity`);
  if (typeof advise_against_starting_swaps !== "boolean")
    throw new Error(
      `The ${name} does not say whether it advises against starting swaps`,
    );
  if (show_in_popup !== undefined && typeof show_in_popup !== "boolean")
    throw new Error(
      `The ${name} does not say true or false for the prompt window`,
    );
  return {
    alert: {
      id: id as number,
      severity: severity as DevAlertSeverity,
      title: plainText(title, MAX_TITLE_LENGTH, false, `title of the ${name}`),
      body: plainText(body, MAX_BODY_LENGTH, true, `body of the ${name}`),
      advise_against_starting_swaps,
      show_in_popup: show_in_popup === true,
    },
    min: versionBound(min_version, `lowest version of the ${name}`),
    max: versionBound(max_version, `highest version of the ${name}`),
    expires: expiry(expires_at, `expiry of the ${name}`),
  };
}

const TIMESTAMP =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

function expiry(value: unknown, name: string): number | null {
  if (value === undefined) return null;
  const time =
    typeof value === "string" && TIMESTAMP.test(value)
      ? Date.parse(value)
      : NaN;
  if (Number.isNaN(time))
    throw new Error(`The ${name} is not a time like 2027-01-31T00:00:00Z`);
  return time;
}

function versionBound(value: unknown, name: string): string | null {
  return value === undefined ? null : validVersion(value, name);
}

function validVersion(value: unknown, name: string): string {
  if (typeof value !== "string" || semver.valid(value) === null)
    throw new Error(`The ${name} is not a version like 1.2.0`);
  return value;
}

function plainText(
  value: unknown,
  maxLength: number,
  lineBreaks: boolean,
  name: string,
): string {
  if (typeof value !== "string" || value.trim() === "")
    throw new Error(`The ${name} is not a text`);
  if (value.length > maxLength)
    throw new Error(`The ${name} is longer than ${maxLength} characters`);
  const allowed = lineBreaks ? /^[\x20-\x7e\n]+$/ : /^[\x20-\x7e]+$/;
  if (!allowed.test(value))
    throw new Error(`The ${name} has a character that is not printable ASCII`);
  return value;
}
