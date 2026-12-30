import { expect, it, vi } from "vitest";
import { settingsReducer, setTheme, Theme } from "gui-shared/store";

const createTheme = vi.hoisted(() => vi.fn());
vi.mock("@mui/material", () => ({ createTheme }));

it("reads and changes the theme setting without building UI themes", () => {
  const initial = settingsReducer(undefined, { type: "init" });
  expect(initial.theme).toBe("dark");
  expect(settingsReducer(initial, setTheme(Theme.Light)).theme).toBe("light");
  expect(createTheme).not.toHaveBeenCalled();
});
