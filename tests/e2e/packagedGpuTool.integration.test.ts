import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { mergeSearchPath } from "../../src/core/hostEnv";
import { writeLoginShellStub } from "../../src/core/loginShellStub";
import { findOnPath, readLoginShellPath } from "../../src/core/userBin";
import { scratchDir } from "../helpers/scratchDirs";
import { noGpuToolEnv } from "./launch";

// Intent: a packaged test launch selects the no-device nvidia-smi even when the
// developer's login shell prepends a folder holding another one and keeps the rest.
it.skipIf(process.platform !== "linux")(
  "a login shell that prepends a competing nvidia-smi does not displace the launch's stub",
  async () => {
    const dir = scratchDir("infinitary-packaged-gpu-tool-");
    const competing = join(dir, "competing-bin");
    mkdirSync(competing);
    writeFileSync(join(competing, "nvidia-smi"), "#!/bin/sh\nexit 7\n");
    chmodSync(join(competing, "nvidia-smi"), 0o755);
    const developer = writeLoginShellStub(join(dir, "developer-shell"), {
      login: `PATH="${competing}:$PATH"; export PATH`,
    });
    const launch = noGpuToolEnv(dir, "/usr/bin:/bin");
    const stub = join(dir, "no-gpu-bin", "nvidia-smi");

    const selectedFor = async (env: Record<string, string>) => {
      const answer = await readLoginShellPath(env, "login");
      if ("miss" in answer) throw new Error(`login shell missed: ${answer.miss}`);
      const childPath = mergeSearchPath(answer.entries, env.PATH, []);
      return findOnPath("nvidia-smi", { PATH: childPath });
    };

    expect(await selectedFor({ SHELL: developer.shell, PATH: launch.PATH ?? "" })).toBe(
      join(competing, "nvidia-smi"),
    );
    expect(await selectedFor({ SHELL: developer.shell, PATH: launch.PATH ?? "", ...launch })).toBe(
      stub,
    );
  },
);
