import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildFileVersion,
  latestReleaseVersion,
  newestRelease,
  startReleaseCheck,
} from "./releaseCheck";

const DAY_MS = 24 * 60 * 60 * 1000;
const WEBSITE = "https://website.test/";
const BUILD_FILE = "https://website.test/build.json";
const LATEST_RELEASE = "https://releases.test/latest";

describe("buildFileVersion", () => {
  it("takes the version of a build file", () => {
    expect(buildFileVersion({ version: "1.3.0", commit: "abc" })).toBe(
      "1.3.0",
    );
  });

  it.each([null, "1.3.0", [{ version: "1.3.0" }]])(
    "refuses the build file %j, which is not an object",
    (file) => {
      expect(() => buildFileVersion(file)).toThrow(
        "The build file is not an object",
      );
    },
  );

  it.each([{}, { version: 130 }, { version: "v1.3.0" }, { version: "1.3" }])(
    "refuses the build file %j, which has no version",
    (file) => {
      expect(() => buildFileVersion(file)).toThrow(
        "The build file has no version like 1.2.0",
      );
    },
  );
});

describe("latestReleaseVersion", () => {
  it("takes the version from the tag of a latest release", () => {
    expect(latestReleaseVersion({ tag_name: "moksha-1.3.0" })).toBe("1.3.0");
  });

  it.each([null, "moksha-1.3.0", [{ tag_name: "moksha-1.3.0" }]])(
    "refuses the latest release %j, which is not an object",
    (file) => {
      expect(() => latestReleaseVersion(file)).toThrow(
        "The latest release is not an object",
      );
    },
  );

  it.each([
    {},
    { tag_name: 130 },
    { tag_name: "1.3.0" },
    { tag_name: "v1.3.0" },
    { tag_name: "moksha-v1.3.0" },
    { tag_name: "moksha-1.3" },
  ])("refuses the latest release %j, which has no tag of a version", (file) => {
    expect(() => latestReleaseVersion(file)).toThrow(
      "The latest release has no tag like moksha-1.2.0",
    );
  });
});

describe("newestRelease", () => {
  it("says that a higher version is newer", () => {
    expect(newestRelease(["1.3.0"], "1.2.0")).toEqual({
      version: "1.3.0",
      newer: true,
    });
  });

  it("says that the same or a lower version is not newer", () => {
    expect(newestRelease(["1.2.0"], "1.2.0").newer).toBe(false);
    expect(newestRelease(["1.1.9"], "1.2.0").newer).toBe(false);
  });

  it("takes the higher version when the sources name different releases", () => {
    expect(newestRelease(["1.3.0", "1.10.0"], "1.2.0").version).toBe("1.10.0");
    expect(newestRelease(["1.10.0", "1.3.0"], "1.2.0").version).toBe("1.10.0");
  });
});

describe("startReleaseCheck", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  const read = vi.fn();
  const failed = vi.fn();

  function answer(sources: { buildFile: unknown; latestRelease: unknown }) {
    fetchMock.mockImplementation(async (url: string) => {
      const source =
        url === BUILD_FILE ? sources.buildFile : sources.latestRelease;
      if (source instanceof Error) throw source;
      if (source instanceof Response) return source;
      return Response.json(source);
    });
  }

  async function check() {
    startReleaseCheck(WEBSITE, LATEST_RELEASE, "1.2.0", read, failed);
    await vi.advanceTimersByTimeAsync(0);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    read.mockReset();
    failed.mockReset();
  });

  it("reads both sources at the start and once a day", async () => {
    answer({
      buildFile: { version: "1.3.0" },
      latestRelease: { tag_name: "moksha-1.3.0" },
    });

    await check();

    const options = expect.objectContaining({
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledWith(BUILD_FILE, options);
    expect(fetchMock).toHaveBeenCalledWith(LATEST_RELEASE, options);
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith({ version: "1.3.0", newer: true });
    expect(failed).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(DAY_MS);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it.each([
    {
      buildFile: { version: "1.3.0" },
      latestRelease: { tag_name: "moksha-1.4.0" },
    },
    {
      buildFile: { version: "1.4.0" },
      latestRelease: { tag_name: "moksha-1.3.0" },
    },
  ])("takes the higher version when the sources disagree: %j", async (sources) => {
    answer(sources);

    await check();

    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith({ version: "1.4.0", newer: true });
    expect(failed).not.toHaveBeenCalled();
  });

  it.each([
    new Response("", { status: 403 }),
    new TypeError("NetworkError"),
    { tag_name: "v1.4.0" },
  ])("uses the build file when the latest release fails with %j", async (latestRelease) => {
    answer({ buildFile: { version: "1.3.0" }, latestRelease });

    await check();

    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith({ version: "1.3.0", newer: true });
    expect(failed).not.toHaveBeenCalled();
  });

  it("uses the latest release when the build file fails", async () => {
    answer({
      buildFile: new Response("", { status: 503 }),
      latestRelease: { tag_name: "moksha-1.2.0" },
    });

    await check();

    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith({ version: "1.2.0", newer: false });
    expect(failed).not.toHaveBeenCalled();
  });

  it("throws nothing at the start when the address of the extension website is not a URL", async () => {
    expect(() =>
      startReleaseCheck("not a URL", LATEST_RELEASE, "1.2.0", read, failed),
    ).not.toThrow();
    await vi.advanceTimersByTimeAsync(0);

    expect(failed).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("checks again at the next interval after a read in which no source worked", async () => {
    answer({
      buildFile: new TypeError("NetworkError"),
      latestRelease: new TypeError("NetworkError"),
    });
    await check();
    expect(failed).toHaveBeenCalledTimes(1);

    answer({
      buildFile: { version: "1.3.0" },
      latestRelease: { tag_name: "moksha-1.3.0" },
    });
    await vi.advanceTimersByTimeAsync(DAY_MS);

    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith({ version: "1.3.0", newer: true });
  });

  it("reports the errors of both sources when no source works", async () => {
    answer({
      buildFile: new Response("", { status: 503 }),
      latestRelease: new TypeError("NetworkError"),
    });

    await check();

    expect(failed).toHaveBeenCalledTimes(1);
    expect(failed).toHaveBeenCalledWith(
      "The build file answered with status 503. NetworkError",
    );
    expect(read).not.toHaveBeenCalled();
  });
});
