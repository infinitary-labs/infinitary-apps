import { join, resolve } from "node:path";
import { build } from "vite";
import { scratchDir } from "./scratchDirs";

/** The process that runs the app's gits (src/core/workspace/gitRunProcess.ts), bundled as the app builds it. */
export async function bundleGitRunProcess(): Promise<string> {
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
      ssr: resolve(root, "src/core/workspace/gitRunProcess.ts"),
      outDir,
      emptyOutDir: false,
      minify: false,
      target: "node24",
      rollupOptions: { output: { format: "es", entryFileNames: "gitRunProcess.mjs" } },
    },
  });
  return join(outDir, "gitRunProcess.mjs");
}
