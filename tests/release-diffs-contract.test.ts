import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadYamlFile } from "./helpers/releaseWorkflows";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const OTHERS = "packaging/pierre-diffs-other-licenses.txt";

type Package = { name: string; version: string; dependencies?: Record<string, string> };

/** A package and everything it depends on, each once as `name version`. */
function broughtBy(name: string, from: string, seen = new Map<string, string>()) {
  let at = from;
  while (!existsSync(join(at, "node_modules", name))) at = dirname(at);
  const dir = realpathSync(join(at, "node_modules", name));
  const found = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Package;
  if (seen.has(found.name)) return seen;
  seen.set(found.name, found.version);
  for (const each of Object.keys(found.dependencies ?? {})) broughtBy(each, dir, seen);
  return seen;
}

/**
 * Diffs and what it brings are bundled into the window's scripts with their
 * license texts stripped, so their copies ride beside the app's.
 */
describe("Diffs release contract", () => {
  it("ships the licenses of Diffs and of every package it brings", () => {
    const { extraResources = [] } = loadYamlFile("electron-builder.yml") as {
      extraResources?: Array<{ from?: unknown; to?: unknown }>;
    };
    const entries = extraResources.map(({ from, to }) => ({ from, to }));
    const own = "node_modules/@pierre/diffs/LICENSE.md";
    expect(entries).toContainEqual({ from: own, to: "licenses/pierre-diffs-LICENSE.txt" });
    expect(readFileSync(join(root, own), "utf8")).toMatch(/Apache License\s+Version 2\.0/);
    expect(entries).toContainEqual({
      from: OTHERS,
      to: "licenses/pierre-diffs-OTHER-LICENSES.txt",
    });

    const listed = readFileSync(join(root, OTHERS), "utf8").split("\n");
    const brought = broughtBy("@shikijs/langs", root, broughtBy("@pierre/diffs", root));
    // Types leave no code in the app, and the Pierre packages share Diffs' own license.
    const others = [...brought].filter(([name]) => !/^@(?:types|pierre)\//.test(name));
    expect(others.length).toBeGreaterThan(20);
    expect(others.map((each) => each.join(" ")).filter((line) => !listed.includes(line))).toEqual(
      [],
    );
    expect(readFileSync(join(root, "NOTICE"), "utf8")).toContain(
      `@pierre/diffs) ${brought.get("@pierre/diffs")}`,
    );
  });
});
