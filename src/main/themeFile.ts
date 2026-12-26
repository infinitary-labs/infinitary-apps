import { constants, unwatchFile, watchFile } from "node:fs";
import { open, stat } from "node:fs/promises";
import { writePrivate } from "@core/devices/identity";
import { BUILT_IN_THEMES, shippedTokens, type ThemeSeed, workOutTheme } from "@shared/colorThemes";
import { savedOwnThemeSchema } from "@shared/ownColorThemes";
import type { ThemeFile } from "@shared/themeFile";

// Six hex values fit in a few hundred bytes. Bound the read itself, not just the stat:
// the file can change between the two, and the path may be a symbolic link.
const MAX_BYTES = 4096;
const INVALID = { colors: null, status: "invalid" } as const;

function checkedColors(seed: ThemeSeed): ThemeSeed | null {
  const { base, faults } = workOutTheme(seed);
  if (!faults.length) return seed;

  // A terminal palette need not distinguish links, work and errors. Change as
  // few roles as possible. Even the matching base can clash with an orange
  // accent, so try the other base and built-in themes before giving up.
  const states = (theme: "dark" | "light") => {
    const tokens = shippedTokens(theme);
    return { hot: tokens["--hot"] as string, danger: tokens["--danger"] as string };
  };
  const alternatives = [
    states(base),
    states(base === "dark" ? "light" : "dark"),
    ...Object.values(BUILT_IN_THEMES).map(({ seed }) => seed),
  ];
  for (const { hot, danger } of alternatives) {
    const warning = { ...seed, hot };
    if (!workOutTheme(warning).faults.length) return warning;
    const error = { ...seed, danger };
    if (!workOutTheme(error).faults.length) return error;
  }
  for (const { hot, danger } of alternatives) {
    const both = { ...seed, hot, danger };
    if (!workOutTheme(both).faults.length) return both;
  }
  return null;
}

async function read(file: string): Promise<NonNullable<ThemeFile>> {
  try {
    if (!(await stat(file)).isFile()) return INVALID;
    const handle = await open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    try {
      const info = await handle.stat();
      if (!info.isFile() || !info.size || info.size > MAX_BYTES) return INVALID;
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(MAX_BYTES + 1));
      if (bytesRead !== info.size) return INVALID;
      const seed = savedOwnThemeSchema.shape.colors.parse(
        JSON.parse(buffer.toString("utf8", 0, bytesRead)),
      );
      const colors = checkedColors(seed);
      return colors ? { colors, status: "ready" } : INVALID;
    } finally {
      await handle.close();
    }
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? { colors: null, status: "missing" }
      : INVALID;
  }
}

/** One reader for every window on this desktop, including the card overlay. */
export class LocalThemeFile {
  private value: ThemeFile = null;
  private following = false;
  private revision = 0;
  private pending = Promise.resolve();

  constructor(
    private readonly file: string,
    private readonly cache: string,
    private readonly changed: (value: ThemeFile) => void,
  ) {}

  current(): ThemeFile {
    return this.value;
  }

  async follow(on: boolean): Promise<void> {
    if (this.following === on) return;
    this.following = on;
    if (on) {
      // Watch the path, not the inode: generators replace whole directories and a
      // link can be dangling when the app starts or between two replacements.
      watchFile(this.file, { persistent: false, interval: 750 }, this.refresh);
      await this.refresh();
    } else {
      unwatchFile(this.file, this.refresh);
      this.revision++;
      this.value = null;
      this.changed(null);
    }
  }

  private readonly refresh = () => {
    // watchFile also reports an initially absent path. Queue that notification
    // behind the startup read so it cannot supersede the fallback before paint.
    const revision = this.revision;
    this.pending = this.pending.then(() => this.load(revision));
    return this.pending;
  };

  private async load(revision: number): Promise<void> {
    if (!this.following || revision !== this.revision) return;
    const next = await read(this.file);
    const previous = this.value?.colors;
    const colors = next.colors ?? previous ?? (await read(this.cache)).colors;
    // A fixed pick can finish while the file is open.
    if (!this.following || revision !== this.revision) return;
    const same = JSON.stringify(previous) === JSON.stringify(colors);
    if (same && next.status === this.value?.status) return;
    if (!same && next.colors) this.remember(next.colors);
    this.value = { colors, status: next.status };
    this.changed(this.value);
  }

  private remember(colors: ThemeSeed): void {
    try {
      writePrivate(this.cache, JSON.stringify(colors));
    } catch {
      // A read-only profile can still keep the last good colors until it closes.
      console.warn("[theme] Could not keep the local colors for the next launch.");
    }
  }
}
