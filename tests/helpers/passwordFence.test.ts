import { execFile } from "node:child_process";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "./scratchDirs";

/**
 * A test run shows no password dialog on the computer it runs on: a Linux
 * desktop with the app installed got one from a test that reached the real
 * polkit, and was left with `pkcheck` waiting on it. The refused calls name
 * an action nothing registers, or only ask a version, so a broken fence
 * still raises no dialog here. This process is fenced the way every process
 * of a run is (closedRun.ts).
 */

const UNKNOWN_ACTION = ["--action-id", "app.infinitary.test.unregistered", "--process", "1"];

function run(program: string, args: string[], env = process.env): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(program, args, { env }, (error, stdout) =>
      error ? reject(error) : resolve(stdout.trim()),
    );
  });
}

function standIn(name: string): { dir: string; path: string } {
  const dir = scratchDir("password-fence-");
  const path = join(dir, name);
  writeFileSync(path, "#!/bin/sh\necho stand-in\n");
  chmodSync(path, 0o755);
  return { dir, path };
}

const REFUSED = /password fence refuses to start it/;

describe.skipIf(process.platform === "win32")("the password fence", () => {
  it.each([
    ["/usr/bin/pkexec", ["--version"]],
    ["/run/current-system/sw/bin/pkexec", ["--version"]],
    ["/usr/bin/pkcheck", [...UNKNOWN_ACTION, "--allow-user-interaction"]],
    ["/nix/store/abc-polkit/bin/pkcheck", [...UNKNOWN_ACTION, "-u"]],
  ])("refuses %s %j before it starts", async (program, args) => {
    await expect(run(program, args)).rejects.toThrow(REFUSED);
  });

  it("lets the system's pkcheck answer where it may not ask", async () => {
    // A computer without pkcheck answers that it is missing; neither is the fence's refusal.
    const answer = await run("/usr/bin/pkcheck", UNKNOWN_ACTION).catch((error) => String(error));
    expect(answer).not.toMatch(REFUSED);
  });

  it.each(["pkexec", "pkcheck"])("runs a test's own %s", async (name) => {
    const own = standIn(name);
    const args = ["--allow-user-interaction"];
    expect(await run(own.path, args)).toBe("stand-in");
    const env = { ...process.env, PATH: `${own.dir}${delimiter}${process.env.PATH}` };
    expect(await run(name, args, env)).toBe("stand-in");
  });

  // A bare name is refused only where the computer has the program, and a
  // Linux computer can have polkit's pkcheck without pkexec.
  it.runIf(existsSync("/usr/bin/pkcheck"))(
    "refuses a bare name the search path finds among the system's programs",
    async () => {
      const env = { ...process.env, PATH: "/usr/bin" };
      const args = [...UNKNOWN_ACTION, "--allow-user-interaction"];
      await expect(run("pkcheck", args, env)).rejects.toThrow(REFUSED);
    },
  );
});
