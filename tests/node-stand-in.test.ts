import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { once } from "node:events";
import { constants, copyFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { writeNodeStandIn } from "./helpers/nodeStandIn";
import { scratchDir } from "./helpers/scratchDirs";

vi.setConfig({ testTimeout: 10_000 });

let child: ChildProcessWithoutNullStreams | undefined;
afterEach(() => {
  child?.kill();
  child = undefined;
});

it("runs a test stand-in with a spaced interpreter, command name, arguments and input", async () => {
  const root = scratchDir("node stand in ");
  const node = join(root, process.platform === "win32" ? "node executable.exe" : "node executable");
  copyFileSync(process.execPath, node, constants.COPYFILE_FICLONE);
  const executable = join(root, "pnpm");
  writeNodeStandIn(
    executable,
    `const { readFileSync } = require('node:fs');
const { basename } = require('node:path');
process.stdout.write(JSON.stringify({name: basename(process.argv[1]), args: process.argv.slice(2), input: readFileSync(0, 'utf8')}));
`,
    node,
  );
  child = spawn(executable, ["build", "a path with spaces", "", "it's quoted"]);
  let output = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (text: string) => {
    output += text;
  });
  child.stdin.end("release\n");
  const [code] = await once(child, "close");
  expect(code).toBe(0);
  expect(JSON.parse(output)).toEqual({
    name: "pnpm",
    args: ["build", "a path with spaces", "", "it's quoted"],
    input: "release\n",
  });
});
