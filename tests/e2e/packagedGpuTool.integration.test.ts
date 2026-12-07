import { execFile } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { readLoginShellPath } from "../../src/core/userBin";
import { scratchDir } from "../helpers/scratchDirs";
import { noGpuToolEnv } from "./launch";

// Intent: a packaged test launch reaches the no-device nvidia-smi even when the
// developer's login shell puts another folder holding one ahead of it.
it.skipIf(process.platform === "win32")(
  "a packaged launch's login-shell path keeps the no-device nvidia-smi ahead of a competing one",
  async () => {
    const dir = scratchDir("infinitary-packaged-gpu-tool-");
    const competing = join(dir, "competing-bin");
    mkdirSync(competing);
    writeFileSync(join(competing, "nvidia-smi"), "#!/bin/sh\nexit 7\n");
    chmodSync(join(competing, "nvidia-smi"), 0o755);

    // The developer's own shell puts the competing folder first, as a profile can.
    const developerShell = join(dir, "developer-shell");
    writeFileSync(
      developerShell,
      `#!/bin/sh\nprintf '%s%s%s' '__INFINITARY_LOGIN_PATH__' '${competing}:/usr/bin:/bin' '__INFINITARY_LOGIN_PATH__'\n`,
    );
    chmodSync(developerShell, 0o755);

    const path = `${competing}:/usr/bin:/bin`;
    const env = { SHELL: developerShell, PATH: path, ...noGpuToolEnv(dir, path) };
    const answer = await readLoginShellPath(env, "login");
    if ("miss" in answer) throw new Error(`login shell missed: ${answer.miss}`);
    const found = await promisify(execFile)("nvidia-smi", [], {
      env: { PATH: answer.entries.join(":") },
    }).catch((error: { code: number }) => error.code);

    expect(found).toBe(1);
  },
);
