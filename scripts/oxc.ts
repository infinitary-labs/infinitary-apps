import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { matchesGlob, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { hostEnv } from "../src/core/hostEnv.ts";
import { jobCores } from "./job-cores.ts";
import { openModuleRunner } from "./moduleRunner.ts";

const SOURCE_DIRS = ["src", "tests", "worker-environments"];
const ROOT_FILE = /^[^/]+\.(?:ts|tsx|json)$/;
const CODE_EXTENSIONS = ["js", "cjs", "mjs", "jsx", "ts", "cts", "mts", "tsx"];
const FORMAT_EXTENSIONS = [...CODE_EXTENSIONS, "json", "jsonc", "css", "html"];
const code = new Set(CODE_EXTENSIONS);
const format = new Set(FORMAT_EXTENSIONS);

function ignored(config: string): string[] {
  return JSON.parse(readFileSync(config, "utf8")).ignorePatterns;
}

export function oxcFiles(files: readonly string[], tool: "oxlint" | "oxfmt"): string[] {
  const excluded = ignored(`.${tool}rc.json`);
  const extensions = tool === "oxlint" ? code : format;
  return files.filter((file) => {
    const slash = file.indexOf("/");
    return (
      extensions.has(file.slice(file.lastIndexOf(".") + 1)) &&
      (slash === -1 ? ROOT_FILE.test(file) : SOURCE_DIRS.includes(file.slice(0, slash))) &&
      !excluded.some((glob) => matchesGlob(file, glob) || matchesGlob(file, `${glob}/**`))
    );
  });
}

const require = createRequire(import.meta.url);

export function oxcBin(tool: "oxlint" | "oxfmt"): string {
  const manifest = require.resolve(`${tool}/package.json`);
  const { bin } = JSON.parse(readFileSync(manifest, "utf8"));
  return resolve(manifest, "..", typeof bin === "string" ? bin : bin[tool]);
}

function allFiles(env: NodeJS.ProcessEnv): string[] {
  return execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--deduplicate"],
    {
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      env,
    },
  )
    .split("\0")
    .filter(Boolean);
}

// Pass literal paths without a shell, in batches below the argument limit on Windows and macOS.
function* batches(files: readonly string[]): Generator<string[]> {
  const limit = process.platform === "win32" ? 24_000 : 120_000;
  let size = 0;
  let batch: string[] = [];
  for (const file of files) {
    const bytes = Buffer.byteLength(file) + 4;
    if (size + bytes > limit && batch.length) {
      yield batch;
      batch = [];
      size = 0;
    }
    batch.push(file);
    size += bytes;
  }
  if (batch.length) yield batch;
}

async function lintJson(files: readonly string[]): Promise<boolean> {
  const json = oxcFiles(files, "oxfmt").filter(
    (file) => /\.jsonc?$/.test(file) && existsSync(file),
  );
  if (json.length === 0) return true;
  const ts = (await import("typescript")).default;
  let valid = true;
  for (const file of json) {
    const source = ts.parseJsonText(file, readFileSync(file, "utf8"));
    function visit(node: import("typescript").Node): void {
      if (ts.isObjectLiteralExpression(node)) {
        const names = new Set<string>();
        for (const property of node.properties) {
          const name = property.name;
          if (!name || !ts.isStringLiteral(name)) continue;
          if (names.has(name.text)) {
            const { line, character } = source.getLineAndCharacterOfPosition(name.getStart(source));
            console.error(
              `${file}:${line + 1}:${character + 1}: Duplicate JSON key ${JSON.stringify(name.text)}`,
            );
            valid = false;
          }
          names.add(name.text);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return valid;
}

function fullPaths(tool: "oxlint" | "oxfmt", selected: readonly string[]): string[] {
  const directories = SOURCE_DIRS.filter(existsSync);
  const roots = selected.filter((file) => !file.includes("/"));
  // A native walk avoids four or more plugin startups on the whole tree.
  const paths =
    tool === "oxlint"
      ? directories
      : directories.map((directory) => `${directory}/**/*.{${FORMAT_EXTENSIONS.join(",")}}`);
  return [...paths, ...roots];
}

async function run(
  mode: string,
  files: string[],
  env: NodeJS.ProcessEnv,
  wholeTree: boolean,
  review = false,
): Promise<number> {
  if (!["check", "fix", "lint", "format"].includes(mode))
    throw new Error(`Unknown Oxc mode: ${mode}`);
  const tools =
    mode === "lint"
      ? (["oxlint"] as const)
      : mode === "format"
        ? (["oxfmt"] as const)
        : (["oxlint", "oxfmt"] as const);
  let failed = mode !== "format" && !(await lintJson(files));
  for (const tool of tools) {
    const options =
      tool === "oxlint"
        ? ["--quiet", ...(mode === "fix" ? ["--fix"] : [])]
        : mode === "check"
          ? ["--check"]
          : ["--write"];
    const selected = oxcFiles(files, tool).filter(existsSync);
    const groups = wholeTree ? [fullPaths(tool, selected)] : batches(selected);
    for (const paths of groups) {
      if (!paths.length) continue;
      const result = spawnSync(
        process.execPath,
        [
          oxcBin(tool),
          "--threads",
          String(Math.min(jobCores(), 4)),
          "--disable-nested-config",
          "--config",
          `.${tool}rc.json`,
          // An outside change's ignore files cannot remove the paths main chose to check.
          ...(review ? ["--no-ignore=vcs,cli"] : []),
          ...options,
          "--",
          ...paths,
        ],
        {
          stdio: "inherit",
          env,
        },
      );
      if (result.error) throw result.error;
      if (result.status !== 0) failed = true;
    }
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, ...paths] = process.argv.slice(2);
  if (!mode) throw new Error("An Oxc mode is required");
  if (mode === "review") {
    if (!process.env.INTAKE_LOAD_GUARD) throw new Error("An outside review must guard code loads");
    // The review runner supplies an isolated environment and refuses to load Vite.
    process.exitCode = paths.length ? await run("check", paths, process.env, false, true) : 0;
  } else {
    const runner = await openModuleRunner();
    try {
      const host = await runner.import<{ hostEnv: typeof hostEnv }>("/src/core/hostEnv.ts");
      const env = host.hostEnv();
      process.exitCode = await run(
        mode,
        paths.length ? paths : allFiles(env),
        env,
        paths.length === 0,
      );
    } finally {
      await runner.close();
    }
  }
}
