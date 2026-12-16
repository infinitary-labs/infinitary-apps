import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";

/**
 * The relay program as its person starts it (docs/relay.md, "Who may use a
 * relay"): an allow list that names no computer stops it before it listens,
 * rather than letting every computer in.
 */
describe("the relay program", () => {
  it("refuses to start with an allow file that names no computer", () => {
    const dir = scratchDir("relay-allow-");
    const file = join(dir, "allow.txt");
    writeFileSync(file, "# no computers yet\n\n");
    const ran = spawnSync(
      process.execPath,
      ["scripts/relay.ts", "--port", "1", "--host", "127.0.0.1", "--allow-file", file],
      { encoding: "utf8", timeout: 20_000 },
    );
    expect(ran.status).toBe(2);
    expect(ran.stderr).toContain("names no computer's pin");
  });
});
