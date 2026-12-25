import { join, resolve } from "node:path";
import { build } from "vite";
import { scratchDir } from "./scratchDirs";

/**
 * The process that runs the app's gits, bundled as the app builds it. The test names its `entry`:
 * scripts/unit-reach.ts reads the paths a test names itself, not a helper's, to choose what a
 * change to that file runs.
 */
export async function bundleGitRunProcess(entry: string): Promise<string> {
  const root = resolve(__dirname, "../..");
  const outDir = scratchDir("infinitary-git-run-process-");
  await build({
    configFile: false,
    logLevel: "silent",
    root,
    resolve: {
      alias: { "@core": resolve(root, "src/core"), "@shared": resolve(root, "src/shared") },
    },
    ssr: { noExternal: true, target: "node" },
    build: {
      ssr: resolve(root, entry),
      outDir,
      emptyOutDir: false,
      minify: false,
      target: "node24",
      rollupOptions: { output: { format: "es", entryFileNames: "gitRunProcess.mjs" } },
    },
  });
  return join(outDir, "gitRunProcess.mjs");
}
