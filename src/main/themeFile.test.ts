import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { JoinedHome } from "@core/devices/joinedHome";
import { ACTIONS } from "@shared/actions";
import { BUILT_IN_THEMES, shippedTokens } from "@shared/colorThemes";
import { appearanceSchema, DEFAULT_SHELL_PREFERENCES } from "@shared/preferences";
import { THEME_FILE_ID, windowTheme } from "@shared/themeFile";
import { expect, it } from "vitest";
import { deferred } from "../../tests/helpers/deferred";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { LocalThemeFile } from "./themeFile";
import { ViewLook } from "./view/viewLook";

// Issue #600: two dark Omarchy palettes must stay distinct. These are the six
// roles from the Tokyo Night and Gruvbox colors.toml files, not the app's presets.
const TOKYO = {
  background: "#1a1b26",
  text: "#a9b1d6",
  accent: "#7aa2f7",
  hot: "#e0af68",
  danger: "#f7768e",
  captain: "#ad8ee6",
};
const GRUVBOX = {
  background: "#282828",
  text: "#d4be98",
  accent: "#7daea3",
  hot: "#d8a657",
  danger: "#ea6962",
  captain: "#d3869b",
};

it("keeps the file choice local even when another computer starts from this look", () => {
  const saved = { theme: "light" as const, colorTheme: "one-light", size: 110 as const };
  const choose = (theme: string) =>
    appearanceSchema.parse(ACTIONS.theme.toRequest({ theme }, saved, (path) => path)[0]);
  const appearance = choose(THEME_FILE_ID);
  expect(appearance).toEqual({ ...saved, colorTheme: THEME_FILE_ID });
  const view = new ViewLook(new JoinedHome(scratchDir("theme-view-")), () => {});
  view.seed({ appearance, layout: DEFAULT_SHELL_PREFERENCES.layout });
  expect(view.get().appearance).toEqual({ theme: "light", size: 110 });
  const file = { status: "ready", colors: GRUVBOX } as const;
  expect(windowTheme(appearance, file)).toBe("dark");
  expect(windowTheme(choose("one-light"), file)).toBe("light");
});

it("retains only checked colors across missing, truncated and unreadable files and a restart", async () => {
  const dir = scratchDir("theme-file-");
  const path = join(dir, "theme.json");
  const cache = join(dir, "cache.json");
  async function launch() {
    const source = new LocalThemeFile(path, cache, () => {});
    try {
      await source.follow(true);
      return source.current();
    } finally {
      await source.follow(false);
    }
  }
  writeFileSync(path, JSON.stringify(GRUVBOX));
  expect(await launch()).toEqual({ status: "ready", colors: GRUVBOX });
  renameSync(path, join(dir, "previous.json"));
  expect(await launch()).toEqual({ status: "missing", colors: GRUVBOX });
  for (const invalid of [
    '{"background":',
    JSON.stringify({ ...TOKYO, background: "#808080" }),
    JSON.stringify({ ...TOKYO, text: "white" }),
    JSON.stringify({ ...TOKYO, captain: undefined }),
    JSON.stringify(TOKYO) + " ".repeat(8192),
  ]) {
    writeFileSync(path, invalid);
    expect(await launch()).toEqual({ status: "invalid", colors: GRUVBOX });
  }
  writeFileSync(path, JSON.stringify(BUILT_IN_THEMES["one-light"].seed));
  expect((await launch())?.colors).toEqual(BUILT_IN_THEMES["one-light"].seed);
});

// Issue #600: an Omarchy template cannot choose different warning and error
// colors when the terminal palette makes them indistinguishable from links.
it("keeps the file palette and replaces only the clashing state colors", async () => {
  const dir = scratchDir("theme-states-");
  const path = join(dir, "theme.json");
  const source = new LocalThemeFile(path, join(dir, "cache.json"), () => {});
  const dark = shippedTokens("dark");
  const starship = {
    background: "#1c1c1e",
    text: "#f5f5f7",
    accent: "#ff9f0a",
    hot: "#ffc27a",
    danger: "#ff5f4a",
    captain: "#ff8fa3",
  };
  const hackerman = {
    background: "#0B0C16",
    text: "#ddf7ff",
    accent: "#82FB9C",
    hot: "#50f7d4",
    danger: "#50f872",
    captain: "#86a7df",
  };
  for (const [file, expected] of [
    [
      { ...TOKYO, danger: TOKYO.accent },
      { ...TOKYO, danger: dark["--danger"] },
    ],
    [starship, { ...starship, hot: BUILT_IN_THEMES["one-light"].seed.hot }],
    [hackerman, { ...hackerman, hot: dark["--hot"], danger: dark["--danger"] }],
  ]) {
    writeFileSync(path, JSON.stringify(file));
    try {
      await source.follow(true);
      expect(source.current()).toEqual({ status: "ready", colors: expected });
    } finally {
      await source.follow(false);
    }
  }
});

it("stops following on a fixed pick, even while the initial read is outstanding", async () => {
  const dir = scratchDir("theme-pick-");
  const path = join(dir, "theme.json");
  const source = new LocalThemeFile(path, join(dir, "cache.json"), () => {});
  writeFileSync(path, JSON.stringify(TOKYO));
  const pending = source.follow(true);
  await source.follow(false);
  await pending;
  expect(source.current()).toBeNull();
});

it("follows replacements of the active theme directory without reopening the window", async () => {
  const dir = scratchDir("theme-swap-");
  const active = join(dir, "theme");
  const staged = join(dir, "next-theme");
  mkdirSync(active);
  mkdirSync(staged);
  writeFileSync(join(active, "colors.json"), JSON.stringify(TOKYO));
  writeFileSync(join(staged, "colors.json"), JSON.stringify(GRUVBOX));
  const changed = deferred<void>();
  const source = new LocalThemeFile(
    join(active, "colors.json"),
    join(dir, "cache.json"),
    (value) => {
      if (value?.colors?.background === GRUVBOX.background) changed.resolve();
    },
  );
  try {
    await source.follow(true);
    expect(source.current()?.colors).toEqual(TOKYO);
    renameSync(active, join(dir, "old"));
    renameSync(staged, active);
    await changed.promise;
    expect(source.current()).toEqual({ status: "ready", colors: GRUVBOX });
  } finally {
    await source.follow(false);
  }
});
