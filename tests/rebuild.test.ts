import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { DEV_USER_DATA_FOLDER, RELEASE_USER_DATA_FOLDER } from "../src/shared/userDataFolders";
import { scratchDir } from "./helpers/scratchDirs.ts";

const script = resolve("scripts/rebuild.sh");

type Home = { support: string; backups: string; install: string; app: string; root: string };

function home(): Home {
  const root = scratchDir("rebuild-test-");
  const app = join(root, "new", "Infinitary Dev.app");
  mkdirSync(join(app, "Contents"), { recursive: true });
  writeFileSync(join(app, "Contents", "marker"), "new");
  return {
    root,
    support: join(root, "support"),
    backups: join(root, "backups"),
    install: join(root, "apps"),
    app,
  };
}

function write(path: string, text: string) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
}

function profile(h: Home, folder: string, devices = true) {
  const dir = join(h.support, folder);
  write(join(dir, "accounts", "registry.json"), '{"a":1}');
  write(join(dir, "auth", "auth.json"), "{}");
  if (devices) {
    write(join(dir, "devices", "home-key.pem"), "SECRET-KEY-MATERIAL");
    write(join(dir, "devices", "devices.json"), "[]");
  }
  write(join(dir, "firstmate.db"), "db");
  write(join(dir, "Cache", "junk"), "cache");
  return dir;
}

function run(h: Home, args: string[]) {
  return spawnSync(
    "bash",
    [
      script,
      "--app-support",
      h.support,
      "--backup-root",
      h.backups,
      "--install-dir",
      h.install,
      ...args,
    ],
    { encoding: "utf8" },
  );
}

describe("scripts/rebuild.sh", () => {
  it("snapshots, installs and keeps the old bundle without touching the profile", () => {
    const h = home();
    const dir = profile(h, DEV_USER_DATA_FOLDER);
    mkdirSync(join(h.install, "Infinitary Dev.app", "Contents"), { recursive: true });
    writeFileSync(join(h.install, "Infinitary Dev.app", "Contents", "marker"), "old");

    const r = run(h, ["--profile", "dev", "--app", h.app]);
    expect(r.status, r.stderr + r.stdout).toBe(0);

    const stamps = readdirSync(join(h.backups, "dev"));
    expect(stamps).toHaveLength(1);
    const backup = join(h.backups, "dev", stamps[0] ?? "");
    expect(statSync(backup).mode & 0o777).toBe(0o700);
    expect(readFileSync(join(backup, "config", "devices", "home-key.pem"), "utf8")).toBe(
      "SECRET-KEY-MATERIAL",
    );
    expect(existsSync(join(backup, "config", "Cache"))).toBe(false);
    expect(readFileSync(join(backup, "manifest.sha256"), "utf8")).toContain(
      "  devices/home-key.pem",
    );

    expect(readFileSync(join(h.install, "Infinitary Dev.app", "Contents", "marker"), "utf8")).toBe(
      "new",
    );
    const baks = readdirSync(h.install).filter((n) => n.startsWith("Infinitary Dev.app.bak-"));
    expect(baks).toHaveLength(1);
    expect(readFileSync(join(h.install, baks[0] ?? "", "Contents", "marker"), "utf8")).toBe("old");
    expect(readFileSync(join(dir, "devices", "home-key.pem"), "utf8")).toBe("SECRET-KEY-MATERIAL");
    expect(r.stdout + r.stderr).not.toContain("SECRET-KEY-MATERIAL");
  });

  it("stops loudly and prints the restore command when a config file goes missing", () => {
    const h = home();
    const dir = profile(h, DEV_USER_DATA_FOLDER);
    // An installer hook that removes a device file stands in for whatever wipes a profile.
    const hook = join(h.root, "new", "Infinitary Dev.app");
    expect(existsSync(hook)).toBe(true);
    // The script cannot run a hook, so the loss is made by a replaced `mv` on PATH.
    const bin = join(h.root, "bin");
    mkdirSync(bin);
    const realMv = spawnSync("which", ["mv"], { encoding: "utf8" }).stdout.trim();
    writeFileSync(
      join(bin, "mv"),
      `#!/bin/sh\nrm -f '${join(dir, "devices", "home-key.pem")}'\nexec ${realMv} "$@"\n`,
    );
    chmodSync(join(bin, "mv"), 0o755);

    const r = spawnSync(
      "bash",
      [
        script,
        "--app-support",
        h.support,
        "--backup-root",
        h.backups,
        "--install-dir",
        h.install,
        "--profile",
        "dev",
        "--app",
        h.app,
      ],
      { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } },
    );
    expect(r.status).toBe(3);
    expect(r.stderr).toContain("MISSING  devices/home-key.pem");
    expect(r.stderr).toContain("ditto");
    expect(r.stderr).toContain(join(h.backups, "dev"));
    expect(r.stderr).not.toContain("SECRET-KEY-MATERIAL");
  });

  it("leaves Singleton entries out of the snapshot and its check", () => {
    const h = home();
    const dir = profile(h, DEV_USER_DATA_FOLDER);
    write(join(dir, "devices", "SingletonLock"), "x");
    write(join(dir, "devices", "SingletonCookie"), "x");
    const r = run(h, ["--profile", "dev", "--app", h.app]);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    const stamp = readdirSync(join(h.backups, "dev"))[0] ?? "";
    const backup = join(h.backups, "dev", stamp);
    expect(existsSync(join(backup, "config", "devices", "SingletonLock"))).toBe(false);
    expect(readFileSync(join(backup, "manifest.sha256"), "utf8")).not.toContain("Singleton");
  });

  it("fails loudly when a file will not copy into the snapshot", () => {
    const h = home();
    const dir = profile(h, DEV_USER_DATA_FOLDER);
    const bin = join(h.root, "bin");
    mkdirSync(bin);
    // A ditto that drops one file stands in for a copy that aborts part way.
    writeFileSync(
      join(bin, "ditto"),
      '#!/bin/sh\ncase "$1" in *home-key.pem) exit 0;; esac\nmkdir -p "$(dirname "$2")"; exec cp -p "$1" "$2"\n',
    );
    chmodSync(join(bin, "ditto"), 0o755);
    const r = spawnSync(
      "bash",
      [
        script,
        "--app-support",
        h.support,
        "--backup-root",
        h.backups,
        "--install-dir",
        h.install,
        "--profile",
        "dev",
        "--app",
        h.app,
      ],
      { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } },
    );
    expect(r.status, r.stderr).toBe(4);
    expect(r.stderr).toContain("devices/home-key.pem");
    expect(existsSync(h.install)).toBe(false);
    expect(readFileSync(join(dir, "devices", "home-key.pem"), "utf8")).toBe("SECRET-KEY-MATERIAL");
  });

  it("--seed-replace moves the dev folder's own entry into the snapshot and brings the release's", () => {
    const h = home();
    const release = profile(h, RELEASE_USER_DATA_FOLDER);
    write(join(release, "accounts", "registry.json"), '{"release":true}');
    const dev = profile(h, DEV_USER_DATA_FOLDER, false);
    write(join(dev, "accounts", "registry.json"), '{"dev":true}');

    const r = run(h, [
      "--profile",
      "dev",
      "--app",
      h.app,
      "--seed-dev-from-release",
      "--seed-replace",
    ]);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(readFileSync(join(dev, "accounts", "registry.json"), "utf8")).toBe('{"release":true}');
    const stamp = readdirSync(join(h.backups, "dev"))[0] ?? "";
    expect(
      readFileSync(join(h.backups, "dev", stamp, "displaced", "accounts", "registry.json"), "utf8"),
    ).toBe('{"dev":true}');
  });

  it("snapshots a config folder that is a symlink", () => {
    const h = home();
    const dir = profile(h, DEV_USER_DATA_FOLDER);
    const real = join(h.root, "elsewhere");
    write(join(real, "keys.json"), "{}");
    spawnSync("ln", ["-s", real, join(dir, "forges")]);
    const r = run(h, ["--profile", "dev", "--app", h.app]);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    const stamp = readdirSync(join(h.backups, "dev"))[0] ?? "";
    expect(readFileSync(join(h.backups, "dev", stamp, "manifest.sha256"), "utf8")).toContain(
      "forges/keys.json",
    );
    expect(existsSync(join(h.backups, "dev", stamp, "config", "forges", "keys.json"))).toBe(true);
  });

  it("--dry-run writes nothing", () => {
    const h = home();
    profile(h, DEV_USER_DATA_FOLDER);
    const r = run(h, ["--profile", "dev", "--app", h.app, "--dry-run"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("dry run: nothing was written");
    expect(existsSync(h.backups)).toBe(false);
    expect(existsSync(h.install)).toBe(false);
  });

  it("seeds only the folders the dev profile lacks and never overwrites", () => {
    const h = home();
    profile(h, RELEASE_USER_DATA_FOLDER);
    const dev = profile(h, DEV_USER_DATA_FOLDER, false);
    write(join(dev, "accounts", "registry.json"), '{"dev":true}');

    const r = run(h, ["--profile", "dev", "--app", h.app, "--seed-dev-from-release"]);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(readFileSync(join(dev, "devices", "home-key.pem"), "utf8")).toBe("SECRET-KEY-MATERIAL");
    expect(readFileSync(join(dev, "accounts", "registry.json"), "utf8")).toBe('{"dev":true}');
    expect(
      readFileSync(join(h.support, RELEASE_USER_DATA_FOLDER, "devices", "devices.json"), "utf8"),
    ).toBe("[]");
  });

  it("refuses to seed the release profile and to build the release app", () => {
    const h = home();
    expect(run(h, ["--profile", "release", "--app", h.app, "--seed-dev-from-release"]).status).toBe(
      1,
    );
    expect(run(h, ["--profile", "release"]).stderr).toContain("never built here");
  });

  it("refuses while the app holds the profile", () => {
    const h = home();
    const dir = profile(h, DEV_USER_DATA_FOLDER);
    spawnSync("ln", ["-s", `host-${process.pid}`, join(dir, "SingletonLock")]);
    const r = run(h, ["--profile", "dev", "--app", h.app]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("quit it first");
  });
});

describe("what can reset a profile", () => {
  it("opens the app's own folder for each profile", () => {
    const h = home();
    const dev = run(h, ["--profile", "dev", "--app", h.app, "--dry-run"]).stdout;
    expect(dev).toContain(`(${join(h.support, DEV_USER_DATA_FOLDER)})`);
    const release = run(h, ["--profile", "release", "--app", h.app, "--dry-run"]).stdout;
    expect(release).toContain(`(${join(h.support, RELEASE_USER_DATA_FOLDER)})`);
  });

  it("the Windows uninstaller keeps the person's data", () => {
    const builder = createRequire(
      createRequire(import.meta.url).resolve("electron-builder/package.json"),
    );
    const yaml = builder("js-yaml") as {
      load(text: string): { nsis?: { deleteAppDataOnUninstall?: boolean } };
    };
    const config = yaml.load(readFileSync(resolve("electron-builder.win.yml"), "utf8"));
    expect(config.nsis?.deleteAppDataOnUninstall).toBe(false);
  });
});
