import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { packagedFiles, packagedModuleFiles } from "./helpers/packagedFiles";

/**
 * app.asar holds the built app (out/), package.json and the node modules it
 * needs, and nothing else of the checkout: electron-builder.yml's `files`.
 * Published 0.8.13 and 0.8.14 alphas carried the whole checkout instead,
 * Markdown, sources, tests and a second self-source among it, because a
 * system's `files` list of plain `!` strings became electron-builder's main
 * rule and an ignore-only main rule copies everything.
 */
const PACKAGES = [
  { config: "electron-builder.yml", platform: "mac" },
  { config: "electron-builder.dev.yml", platform: "mac" },
  { config: "electron-builder.linux.yml", platform: "linux" },
  { config: "electron-builder.win.yml", platform: "win" },
];

const root = join(__dirname, "..");

/** Every file of the project folder but node_modules, which electron-builder copies separately. */
function projectFiles(dir = root): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "node_modules" || entry.name === ".git" ? [] : projectFiles(path);
    }
    return [relative(root, path)];
  });
}

describe.each(PACKAGES)("app.asar under $config ($platform)", ({ config, platform }) => {
  it("takes no file of the project folder but package.json and the built app", async () => {
    const copies = await packagedFiles(config, platform);
    const taken = projectFiles().filter((path) => copies(path));
    expect(taken.filter((path) => !path.startsWith("out/"))).toEqual(["package.json"]);
  });

  it("takes the built app without its source maps or Markdown", async () => {
    const copies = await packagedFiles(config, platform);
    expect(copies("out/main/index.js")).toBe(true);
    expect(copies("out/renderer/index.html")).toBe(true);
    expect(copies("out/main/index.js.map")).toBe(false);
    expect(copies("out/main/README.md")).toBe(false);
  });
});

/**
 * Issue #1127: app.asar leaves out what no packaged code loads from node_modules,
 * TypeScript sources and type files, Pi's own command bundle and its docs' pictures,
 * TypeScript's command-line compiler and translated messages, SQLite's C sources
 * and the copies of React the window bundles, and keeps what the app loads.
 */
const MODULE_PACKAGES = [
  { config: "electron-builder.yml", platform: "mac", arch: "arm64" },
  { config: "electron-builder.dev.yml", platform: "mac", arch: "arm64" },
  { config: "electron-builder.linux.yml", platform: "linux", arch: "x64" },
  { config: "electron-builder.win.yml", platform: "win", arch: "x64" },
];

describe.each(MODULE_PACKAGES)(
  "node_modules in app.asar under $config ($platform)",
  ({ config, platform, arch }) => {
    it("leaves out files no packaged code loads", async () => {
      const copies = await packagedModuleFiles(config, platform, arch);
      const leftOut = [
        "node_modules/@grpc/grpc-js/src/admin.ts",
        "node_modules/openai/src/internal/auth/x509-transport-state.cts",
        "node_modules/@hono/node-server/dist/conninfo.d.cts",
        "node_modules/@earendil-works/pi-coding-agent/dist/bundle/chunks/anthropic.js",
        "node_modules/@earendil-works/pi-coding-agent/docs/images/exy.png",
        "node_modules/typescript/lib/_tsc.js",
        "node_modules/typescript/lib/de/diagnosticMessages.generated.json",
        "node_modules/typescript/lib/zh-cn/diagnosticMessages.generated.json",
        "node_modules/better-sqlite3/deps/sqlite3/sqlite3.c",
        "node_modules/better-sqlite3/src/better_sqlite3.cpp",
        "node_modules/react/index.js",
        "node_modules/react-dom/cjs/react-dom-client.production.js",
        "node_modules/scheduler/cjs/scheduler.production.js",
      ];
      expect(leftOut.filter((path) => copies(path))).toEqual([]);
    });

    it("keeps the files the app loads and the licenses of the code it bundles", async () => {
      const copies = await packagedModuleFiles(config, platform, arch);
      const kept = [
        "node_modules/openai/index.js",
        "node_modules/@grpc/grpc-js/build/src/admin.js",
        "node_modules/@earendil-works/pi-coding-agent/dist/index.js",
        "node_modules/@earendil-works/pi-coding-agent/dist/config.js",
        "node_modules/@earendil-works/pi-coding-agent/package.json",
        "node_modules/typescript/lib/typescript.js",
        "node_modules/typescript/package.json",
        "node_modules/better-sqlite3/lib/index.js",
        "node_modules/react/LICENSE",
        "node_modules/react-dom/LICENSE",
        "node_modules/scheduler/LICENSE",
      ];
      expect(kept.filter((path) => !copies(path))).toEqual([]);
    });
  },
);

// Issue #1127: a Mac's app.asar carried every system's SQLite addon.
describe("SQLite's prebuilt addons in app.asar", () => {
  it.each(["arm64", "x64"])("keeps only the Mac's own on a Mac (%s)", async (arch) => {
    const copies = await packagedModuleFiles("electron-builder.yml", "mac", arch);
    const prebuilds = [
      "darwin-arm64",
      "darwin-x64",
      "linux-x64",
      "linuxmusl-x64",
      "win32-arm64",
      "win32-x64",
    ].filter((name) => copies(`node_modules/better-sqlite3/prebuilds/${name}.node`));
    expect(prebuilds).toEqual(["darwin-arm64", "darwin-x64"]);
  });
});
