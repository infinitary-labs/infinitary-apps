import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export function packageLinuxArm64(options: {
  root: string;
  platform: string;
  arch: string;
  run: (args: string[]) => number;
}): number {
  const { root, platform, arch, run } = options;
  if (platform !== "linux" || arch !== "arm64")
    throw new Error("This development build requires a native Linux ARM64 host.");

  const helper = resolve(root, "vendor/load-bin/infinitary-load-supervisor");
  rmSync(helper, { force: true });
  rmSync(`${helper}.source`, { force: true });

  const built = run(["run", "build"]);
  if (built !== 0) return built;
  return run([
    "exec", "electron-builder", "--linux", "dir", "--arm64",
    "--publish", "never", "--config", "electron-builder.linux-arm64-dev.yml",
  ]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length !== 2) throw new Error("This development build accepts no arguments.");
    const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
    const execPath = process.env.npm_execpath;
    const [program, prefix]: [string, string[]] = !execPath
      ? ["pnpm", []]
      : /\.[cm]?js$/.test(execPath)
        ? [process.execPath, [execPath]]
        : [execPath, []];
    process.exitCode = packageLinuxArm64({
      root,
      platform: process.platform,
      arch: process.arch,
      run: (args) => {
        const result = spawnSync(program, [...prefix, ...args], { cwd: root, env: process.env, stdio: "inherit" });
        if (result.error) throw result.error;
        return result.status ?? 1;
      },
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
