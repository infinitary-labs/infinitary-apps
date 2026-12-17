import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";

const repoRoot = resolve(import.meta.dirname, "../../..");

/**
 * The relay program as its person starts it (docs/relay.md, "Who may use a
 * relay"): an allow file that names no computer stops it before it
 * listens, rather than letting every computer in.
 */
describe("the relay program", () => {
  const start = (...args: string[]) =>
    spawnSync(
      process.execPath,
      ["scripts/relay.ts", "--port", "1", "--host", "127.0.0.1", ...args],
      {
        cwd: repoRoot,
        encoding: "utf8",
        timeout: 20_000,
      },
    );

  it("refuses to start with an allow file that names no computer, even beside --allow", () => {
    const dir = scratchDir("relay-allow-");
    const file = join(dir, "allow.txt");
    writeFileSync(file, "# no computers yet\n\n");
    for (const ran of [
      start("--allow-file", file),
      start("--allow", "A".repeat(43), "--allow-file", file),
    ]) {
      expect(ran.status).toBe(2);
      expect(ran.stderr).toContain("names no computer's pin");
    }
  });

  it("refuses to start with an allow file named by an empty path", () => {
    const ran = start("--allow-file", "");
    expect(ran.status).toBe(2);
    expect(ran.stderr).toContain("names no computer's pin");
  });
});
