import { chmodSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { receiptWords, SECRETS_LOADER_WORDS } from "./commandWords";
import { loaderMessage, loadsBesideItself, prepareRecipient } from "./recipient";

/**
 * Intent: SCR-394, "Secrets inject copies dylib-linked programs so they
 * abort". A program that loads a library by a path relative to itself
 * (`@rpath/`) runs where it is, hashed again right before it starts, and when
 * the system's loader ends a launch its message reaches the receipt instead of
 * an unexplained signal.
 */

/** A 64-bit Mach-O header with one load-dylib command per name, as `clang` writes it. */
function machO(libraries: string[]): Buffer {
  const commands = libraries.map((name) => {
    const size = Math.ceil((24 + name.length + 1) / 8) * 8;
    const command = Buffer.alloc(size);
    command.writeUInt32LE(0x0c, 0);
    command.writeUInt32LE(size, 4);
    command.writeUInt32LE(24, 8);
    command.write(name, 24, "utf8");
    return command;
  });
  const header = Buffer.alloc(32);
  header.writeUInt32LE(0xfeedfacf, 0);
  header.writeUInt32LE(commands.length, 16);
  header.writeUInt32LE(
    commands.reduce((sum, command) => sum + command.length, 0),
    20,
  );
  return Buffer.concat([header, ...commands]);
}

/** A universal file whose slices sit 4 KiB apart, from the first at 4 KiB. */
function universal(slices: Buffer[]): Buffer {
  const file = Buffer.alloc(4096 * (slices.length + 1));
  file.writeUInt32BE(0xcafebabe, 0);
  file.writeUInt32BE(slices.length, 4);
  slices.forEach((slice, index) => {
    const at = 4096 * (index + 1);
    file.writeUInt32BE(at, 8 + index * 20 + 8);
    file.writeUInt32BE(slice.length, 8 + index * 20 + 12);
    slice.copy(file, at);
  });
  return file;
}

const SYSTEM = "/usr/lib/libSystem.B.dylib";
const DYLD = [
  "dyld[612]: Library not loaded: @rpath/libvendor.dylib",
  "  Referenced from: <6B1D> /private/var/runs/inputs/program/tool",
  "  Reason: tried: '/private/var/runs/inputs/program/libvendor.dylib' (no such file)",
];

describe("a program that loads a library beside itself", () => {
  it("is found by its relative library path, in a plain or universal file, and not by an absolute one", async () => {
    const dir = realpathSync(scratchDir("secrets-macho-"));
    const write = (name: string, bytes: Buffer | string) => {
      writeFileSync(join(dir, name), bytes);
      return join(dir, name);
    };
    expect(await loadsBesideItself(write("rpath", machO([SYSTEM, "@rpath/libvendor.dylib"])))).toBe(
      true,
    );
    expect(await loadsBesideItself(write("exe", machO(["@executable_path/lib/libx.dylib"])))).toBe(
      true,
    );
    expect(await loadsBesideItself(write("loader", machO(["@loader_path/libx.dylib"])))).toBe(true);
    expect(await loadsBesideItself(write("system", machO([SYSTEM])))).toBe(false);
    expect(
      await loadsBesideItself(
        write("fat", universal([machO([SYSTEM]), machO([SYSTEM, "@rpath/libvendor.dylib"])])),
      ),
    ).toBe(true);
    expect(await loadsBesideItself(write("script", "#!/bin/sh\necho @rpath/libx.dylib\n"))).toBe(
      false,
    );
    expect(await loadsBesideItself(write("short", "abc"))).toBe(false);
    expect(await loadsBesideItself(join(dir, "missing"))).toBe(false);
  });

  it("runs where it is and is hashed again before it starts, never from a private copy", async () => {
    const root = realpathSync(scratchDir("secrets-rpath-"));
    const tools = join(root, "tools");
    mkdirSync(tools);
    const tool = join(tools, "vendor-tool");
    writeFileSync(tool, machO([SYSTEM, "@rpath/libvendor.dylib"]));
    chmodSync(tool, 0o755);
    const recipient = await prepareRecipient(
      { argv: [tool], cwd: root, env: { KEY: "image-key" } },
      join(root, "run"),
      "/usr/bin:/bin",
    );
    if ("refused" in recipient) throw new Error(`Refused: ${recipient.refused}`);
    expect(recipient.facts.executable).toMatchObject({ path: tool, copied: false });
    expect(await recipient.check()).toBe(true);
    writeFileSync(tool, machO([SYSTEM, "@rpath/libvendor.dylib", "@rpath/libother.dylib"]));
    expect(await recipient.check()).toBe(false);
    await recipient.dispose();
  });
});

describe("the loader's message when a launch aborts", () => {
  it("reads the loader's lines and nothing else of the program's output", () => {
    const stderr = ["starting up", ...DYLD, "not part of it", "dyld: later line"].join("\n");
    expect(loaderMessage(stderr, {})).toBe(DYLD.join("\n"));
    expect(loaderMessage("a plain failure\nexit soon\n", {})).toBeUndefined();
  });

  it("drops a message that holds a value the run was given", () => {
    const leaked = [DYLD[0], "  Reason: tried: '/runs/invented-image-key/libvendor.dylib'"].join(
      "\n",
    );
    expect(loaderMessage(leaked, { KEY: Buffer.from("invented-image-key") })).toBeUndefined();
  });

  it("reaches the result of a launch a signal ended, with the signal", async () => {
    const root = realpathSync(scratchDir("secrets-loader-"));
    const cwd = join(root, "project");
    mkdirSync(cwd);
    const script = [
      "#!/bin/sh",
      'echo "never part of the report" >&2',
      ...DYLD.map((line) => `echo "${line}" >&2`),
      "kill -9 $$",
    ];
    writeFileSync(join(cwd, "abort.sh"), `${script.join("\n")}\n`);
    const recipient = await prepareRecipient(
      { argv: ["/bin/sh", "abort.sh"], cwd, env: { KEY: "image-key" } },
      join(root, "run"),
      "/usr/bin:/bin",
    );
    if ("refused" in recipient) throw new Error(`Refused: ${recipient.refused}`);
    const ended = await recipient.launch(
      { KEY: Buffer.from("invented-image-key") },
      { PATH: "/usr/bin:/bin" },
      () => true,
    );
    expect(ended).toEqual({ signal: "SIGKILL", loader: DYLD.join("\n") });
    await recipient.dispose();
    expect(receiptWords({ request: "r", state: "unknown", loader: DYLD.join("\n") })).toBe(
      SECRETS_LOADER_WORDS.ended(DYLD.join("\n")),
    );
  });
});
