import { build, type Plugin, type Rollup } from "vite";

/**
 * A frame program written as modules, such as Observe's (docs/ui-plugins.md,
 * "Frame scripts are their own compilation"), is still served as one classic
 * script: the frame host hands its document a single inline script,
 * hash-pinned per mount, and the frame loads nothing else. Importing an
 * entry with `?frame-script` bundles it and every module it imports into
 * that script, as a string.
 *
 * `frameScriptPlugin` is in the renderer build and in Vitest, so the app and
 * the tests serve the same text. In development each bundled module is
 * watched, so editing any of them reloads the script.
 */
const QUERY = "?frame-script";

export type FrameScript = {
  /** The classic script the frame is served. */
  code: string;
  /** Every module bundled into it, the entry included. */
  modules: string[];
};

export async function bundleFrameScript(entry: string): Promise<FrameScript> {
  const output = await build({
    configFile: false,
    logLevel: "silent",
    publicDir: false,
    build: {
      write: false,
      minify: false,
      reportCompressedSize: false,
      // The frame's Chromium runs the program as written: nothing is lowered.
      target: "esnext",
      // An IIFE with no exports is a classic script; Vite asks a name of every IIFE.
      lib: { entry, formats: ["iife"], name: "frameScript" },
      rollupOptions: {
        // A template script runs as a sloppy classic script, so the bundle
        // adds no "use strict", which would change how its code runs.
        output: { strict: false },
      },
    },
  });
  const outputs = (Array.isArray(output) ? output : [output]) as Rollup.RollupOutput[];
  const files = outputs.flatMap((result) => result.output);
  const [chunk] = files;
  if (files.length !== 1 || chunk?.type !== "chunk")
    throw new Error(
      `a frame script bundles into one script; ${entry} gave ${files.map((file) => file.fileName).join(", ")}`,
    );
  return { code: chunk.code, modules: chunk.moduleIds };
}

export function frameScriptPlugin(): Plugin {
  return {
    name: "frame-script",
    async load(id) {
      if (!id.endsWith(QUERY)) return null;
      const { code, modules } = await bundleFrameScript(id.slice(0, -QUERY.length));
      for (const module of modules) this.addWatchFile(module);
      return `export default ${JSON.stringify(code)};\n`;
    },
  };
}
