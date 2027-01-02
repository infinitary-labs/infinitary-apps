import type { Plugin } from "vite";

/**
 * Leaves out of the window the parts of Diffs the change reader never uses
 * (docs/card-authoring.md, "Reading a change's lines"): its second
 * highlighter, the WebAssembly engine, its own themes and the grammars it
 * lists for every language. Diffs loads each only when asked for it, and
 * `design/cards/diffLook.ts` asks for none; without this, hundreds of files
 * no one can reach would ship with the app.
 *
 * The build fails once what Diffs brings passes `MOST_BYTES`, so an update
 * that grows it is seen before it ships.
 */
const LEFT_OUT = new Map([
  ["./backends/highlights.js", "HighlightsHighlighter"],
  ["@pierre/highlights/themes/loader", "themes"],
  ["@pierre/theming/themes", "themes"],
  ["shiki/langs", "bundledLanguages"],
  ["shiki/wasm", "default"],
  ["shiki/engine/oniguruma", "createOnigurumaEngine"],
]);

/** Diffs, its highlighter and the languages `codeLanguages.ts` names, before the build shortens them. */
const BROUGHT = /\/node_modules\/(?:@pierre\/diffs|@shikijs\/[^/]+|shiki)\//;
const MOST_BYTES = 4_300_000;

const STAND_IN = "\0diff-reader-left-out:";

export function diffReaderPartsPlugin(): Plugin {
  return {
    name: "infinitary:diff-reader-parts",
    enforce: "pre",
    resolveId(source, importer) {
      const part = LEFT_OUT.get(source);
      return part && importer?.includes("/@pierre/diffs/") ? STAND_IN + part : undefined;
    },
    load(id) {
      if (!id.startsWith(STAND_IN)) return undefined;
      const name = id.slice(STAND_IN.length);
      // Diffs reads an empty catalog as one that lacks the name it looks for.
      return name === "default" ? "export default {};" : `export const ${name} = {};`;
    },
    generateBundle(_options, bundle) {
      let bytes = 0;
      for (const part of Object.values(bundle))
        if (part.type === "chunk")
          for (const [id, { renderedLength }] of Object.entries(part.modules))
            if (BROUGHT.test(id.replaceAll("\\", "/"))) bytes += renderedLength;
      if (bytes > MOST_BYTES)
        this.error(
          `The change reader's Diffs brings ${bytes} bytes, over its limit of ${MOST_BYTES} (scripts/diff-reader-parts.ts). Leave out what no one reaches, or raise the limit and say why.`,
        );
    },
  };
}
