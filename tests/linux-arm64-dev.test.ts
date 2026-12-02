import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Configuration } from "electron-builder";
import { beforeAll, describe, expect, it } from "vitest";
import { packageLinuxArm64 } from "../scripts/package-linux-arm64.ts";
import { packagedFlavor } from "../src/main/userDataDir";
import { removeLater, scratchDir } from "./helpers/scratchDirs";

const root = join(__dirname, "..");
const require = createRequire(import.meta.url);
const builder = createRequire(require.resolve("electron-builder/package.json"));
// electron-builder initializes jiti even for YAML. Register its temp cache
// with the test's existing cleanup owner.
removeLater(join(tmpdir(), "jiti"));
const { getConfig, validateConfiguration } = builder(
  "app-builder-lib/out/util/config/config.js",
) as {
  getConfig: (root: string, file: string, options: undefined) => Promise<Configuration>;
  validateConfiguration: (config: Configuration, logger: { isEnabled: boolean }) => Promise<void>;
};
type Filter = (file: string, stat: { isDirectory: () => boolean }) => boolean;
const { getNodeModuleFileMatcher, getFileMatchers } = builder(
  "app-builder-lib/out/fileMatcher.js",
) as {
  getNodeModuleFileMatcher: (
    from: string,
    to: string,
    expand: (value: string) => string,
    linux: Configuration["linux"],
    packager: { config: Configuration; debugLogger: { isEnabled: boolean } },
  ) => { createFilter: () => Filter };
  getFileMatchers: (
    config: Configuration,
    name: string,
    to: string,
    options: {
      defaultSrc: string;
      globalOutDir: string;
      macroExpander: (value: string) => string;
      customBuildOptions: Configuration["linux"];
    },
  ) => { createFilter: () => Filter }[];
};

const configFile = "electron-builder.linux-arm64-dev.yml";
let config: Configuration;
let release: Configuration;
beforeAll(async () => {
  config = await getConfig(root, configFile, undefined);
  release = await getConfig(root, "electron-builder.linux.yml", undefined);
});

function nativeFilter(configuration: Configuration): (file: string) => boolean {
  const filter = getNodeModuleFileMatcher(root, root, (value) => value, configuration.linux, {
    config: configuration,
    debugLogger: { isEnabled: false },
  }).createFilter();
  return (file) => filter(join(root, file), { isDirectory: () => false });
}

function cachedHelper(): { directory: string; helper: string; stamp: string } {
  const directory = scratchDir("infinitary-arm64-build-");
  const helper = join(directory, "vendor/load-bin/infinitary-load-supervisor");
  mkdirSync(dirname(helper), { recursive: true });
  writeFileSync(helper, "cached executable for another architecture");
  const stamp = `${helper}.source`;
  writeFileSync(stamp, "cached source stamp");
  return { directory, helper, stamp };
}

describe("the native Linux ARM64 development build", () => {
  it("loads a dev-only directory config with the release's fuses, resources and sandbox", async () => {
    await validateConfiguration(config, { isEnabled: false });
    expect(config.appId).toBe("com.getinfinitary.infinitary.dev");
    expect(config.productName).toBe("infinitary-dev");
    expect(packagedFlavor(() => JSON.stringify(config.extraMetadata))).toBe("dev");
    expect(config.extraMetadata?.desktopName).toBe("infinitary-dev.desktop");
    expect(config.directories?.output).toBe("dist/linux-arm64-dev");
    expect(config.linux?.target).toBe("dir");
    expect(config.linux?.files).toBeNull();
    expect(config.linux?.executableName).toBe("infinitary-dev");
    expect(config.linux?.desktop?.entry).toMatchObject({
      Name: "Infinitary Dev",
      StartupWMClass: "infinitary-dev",
    });
    expect(config.asar).toBe(true);
    expect(config.electronFuses).toEqual(release.electronFuses);
    expect(config.electronFuses).toMatchObject({
      runAsNode: false,
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false,
      enableEmbeddedAsarIntegrityValidation: true,
      onlyLoadAppFromAsar: true,
      enableCookieEncryption: true,
    });
    expect(config.extraResources).toEqual(release.extraResources);
    expect(config.afterPack).toBe(release.afterPack);
    expect(config.npmRebuild).toBe(false);
    expect(config.publish).toBeNull();
    expect(config.mac?.identity).toBeNull();
    expect(config.mac?.sign).toBeNull();
    expect(config.linux?.executableArgs).toEqual([]);
    expect(release.linux?.target).toEqual([
      { target: "deb", arch: ["x64"] },
      { target: "rpm", arch: ["x64"] },
      { target: "AppImage", arch: ["x64"] },
    ]);
  });

  it("keeps only glibc ARM64 SQLite, ONNX and pi-tui prebuilds from the installed packages", () => {
    const includes = nativeFilter(config);
    const directories = [
      ["node_modules/better-sqlite3/prebuilds", "linux-arm64.node"],
      ["node_modules/onnxruntime-node/bin/napi-v6", "linux/arm64/"],
      ["node_modules/@earendil-works/pi-tui/native", "linux/prebuilds/linux-arm64/"],
    ] as const;
    for (const [directory, target] of directories) {
      const installed = directory.includes("pi-tui")
        ? join(
            dirname(
              require.resolve("@earendil-works/pi-tui", {
                paths: [realpathSync(join(root, "node_modules/@earendil-works/pi-coding-agent"))],
              }),
            ),
            "../native",
          )
        : join(root, directory);
      const binaries = readdirSync(installed, { recursive: true, encoding: "utf8" }).filter(
        (name) => /\.(node|dll|dylib)$|\.so(?:\.|$)/.test(name),
      );
      expect(binaries.length, directory).toBeGreaterThan(0);
      const kept = binaries.filter((name) => includes(`${directory}/${name}`));
      expect(kept.length, directory).toBeGreaterThan(0);
      expect(
        kept.every((name) => name === target || name.startsWith(target)),
        directory,
      ).toBe(true);
      for (const name of binaries.filter((name) => name === target || name.startsWith(target))) {
        expect(includes(`${directory}/${name}`), name).toBe(true);
        const bytes = readFileSync(join(installed, name));
        expect(bytes.subarray(0, 4).toString("hex"), name).toBe("7f454c46");
        expect(bytes.readUInt16LE(18), name).toBe(183);
        if (name.endsWith(".node"))
          expect(
            bytes.includes("napi_register_module_v1") || bytes.includes("napi_module_register"),
            `${name} Node-API registration`,
          ).toBe(true);
      }
    }
    expect(includes("node_modules/@anthropic-ai/claude-agent-sdk-linux-arm64/claude")).toBe(false);
    expect(includes("node_modules/koffi/index.cjs")).toBe(true);
    expect(includes("node_modules/better-sqlite3/lib/index.js")).toBe(true);
  });

  it("includes and unpacks ARM64 Koffi and ONNX without the release's x64 exclusions", () => {
    const includes = nativeFilter(config);
    const koffi = "node_modules/@koromix/koffi-linux-arm64/linux_arm64/koffi.node";
    expect(includes(koffi)).toBe(true);
    expect(nativeFilter(release)(koffi)).toBe(false);
    expect(includes("node_modules/@koromix/koffi-linux-arm64/musl_arm64/koffi.node")).toBe(false);
    const manifest = JSON.parse(
      readFileSync(join(root, "node_modules/koffi/package.json"), "utf8"),
    ) as {
      optionalDependencies: Record<string, string>;
    };
    for (const name of Object.keys(manifest.optionalDependencies)) {
      expect(includes(`node_modules/${name}/addon/koffi.node`), name).toBe(
        name === "@koromix/koffi-linux-arm64",
      );
    }
    const unpackers = getFileMatchers(config, "asarUnpack", root, {
      defaultSrc: root,
      globalOutDir: join(root, "dist/linux-arm64-dev"),
      macroExpander: (value) => value,
      customBuildOptions: config.linux,
    });
    for (const file of [
      koffi,
      "node_modules/onnxruntime-node/bin/napi-v6/linux/arm64/onnxruntime_binding.node",
    ]) {
      expect(
        unpackers.some((matcher) =>
          matcher.createFilter()(join(root, file), { isDirectory: () => false }),
        ),
        file,
      ).toBe(true);
    }
  });

  it.each([
    ["darwin", "arm64"],
    ["linux", "x64"],
    ["win32", "arm64"],
  ])("refuses %s %s before any command or helper deletion", (platform, arch) => {
    const { directory, helper, stamp } = cachedHelper();
    const commands: string[][] = [];
    expect(() =>
      packageLinuxArm64({
        root: directory,
        platform,
        arch,
        run: (args) => {
          commands.push(args);
          return 0;
        },
      }),
    ).toThrow();
    expect(commands).toEqual([]);
    expect(existsSync(helper)).toBe(true);
    expect(existsSync(stamp)).toBe(true);
  });

  it("rebuilds the helper before packaging an unpublished ARM64 directory", () => {
    const { directory, helper, stamp } = cachedHelper();
    const commands: string[][] = [];
    expect(
      packageLinuxArm64({
        root: directory,
        platform: "linux",
        arch: "arm64",
        run: (args) => {
          expect(existsSync(helper)).toBe(false);
          expect(existsSync(stamp)).toBe(false);
          commands.push(args);
          return 0;
        },
      }),
    ).toBe(0);
    expect(commands).toEqual([
      ["run", "build"],
      [
        "exec",
        "electron-builder",
        "--linux",
        "dir",
        "--arm64",
        "--publish",
        "never",
        "--config",
        configFile,
      ],
    ]);
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    expect(pkg.scripts["package:linux:arm64"]).toBe("node scripts/package-linux-arm64.ts");
    for (const generator of [
      "generate-messages.ts",
      "copy-ort-assets.mjs",
      "generate-self-source.mjs",
      "release-notes.ts generate --dev",
    ])
      expect(pkg.scripts.prebuild).toContain(generator);
  });

  it.each([0, 1])("propagates failure from build step %i and stops", (failing) => {
    const { directory } = cachedHelper();
    const commands: string[][] = [];
    expect(
      packageLinuxArm64({
        root: directory,
        platform: "linux",
        arch: "arm64",
        run: (args) => {
          commands.push(args);
          return commands.length - 1 === failing ? 23 : 0;
        },
      }),
    ).toBe(23);
    expect(commands).toHaveLength(failing + 1);
  });
});
