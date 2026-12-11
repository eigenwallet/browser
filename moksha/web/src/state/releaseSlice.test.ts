import { describe, expect, it } from "vitest";
import {
  releaseNoticeClosed,
  releaseRead,
  releaseReadFailed,
  releaseSlice,
  selectNewerRelease,
  selectNewestRelease,
  selectOpenRelease,
  selectReleaseReadError,
  type ReleaseState,
} from "./releaseSlice";

const reduce = releaseSlice.reducer;
const root = (release: ReleaseState) => ({ release });

const newer = { version: "1.3.0", newer: true };

describe("releaseSlice", () => {
  it("has no release before the first read", () => {
    const state = reduce(undefined, { type: "init" });

    expect(selectNewestRelease(root(state))).toBeNull();
    expect(selectOpenRelease(root(state))).toBeNull();
    expect(selectReleaseReadError(root(state))).toBeNull();
  });

  it("shows a release that is newer than this extension", () => {
    const state = reduce(undefined, releaseRead(newer));

    expect(selectOpenRelease(root(state))).toBe("1.3.0");
  });

  it("shows no release that is not newer than this extension", () => {
    const state = reduce(
      undefined,
      releaseRead({ version: "1.2.0", newer: false }),
    );

    expect(selectNewestRelease(root(state))).toEqual({
      version: "1.2.0",
      newer: false,
    });
    expect(selectOpenRelease(root(state))).toBeNull();
    expect(selectNewerRelease(root(state))).toBeNull();
  });

  it("hides a closed release until a release after it", () => {
    let state = reduce(undefined, releaseRead(newer));
    state = reduce(state, releaseNoticeClosed("1.3.0"));
    expect(selectOpenRelease(root(state))).toBeNull();
    expect(selectNewerRelease(root(state))).toBe("1.3.0");

    state = reduce(state, releaseRead(newer));
    expect(selectOpenRelease(root(state))).toBeNull();

    state = reduce(state, releaseRead({ version: "1.3.1", newer: true }));
    expect(selectOpenRelease(root(state))).toBe("1.3.1");
  });

  it("keeps the newest release when a later read fails", () => {
    let state = reduce(undefined, releaseRead(newer));
    state = reduce(state, releaseReadFailed("NetworkError"));

    expect(selectReleaseReadError(root(state))).toBe("NetworkError");
    expect(selectOpenRelease(root(state))).toBe("1.3.0");
  });

  it("drops the error of a failed read when a later read works", () => {
    let state = reduce(undefined, releaseReadFailed("NetworkError"));
    state = reduce(state, releaseRead(newer));

    expect(selectReleaseReadError(root(state))).toBeNull();
  });
});
