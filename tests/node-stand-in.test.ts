import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { writeNodeStandIn } from "./helpers/nodeStandIn";
import { scratchDir } from "./helpers/scratchDirs";

vi.setConfig({ testTimeout: 10_000 });

it("runs a test stand-in with its original command name, arguments and input", () => {
  const executable = join(scratchDir("node stand in "), "pnpm");
  writeNodeStandIn(
    executable,
    `const { readFileSync } = require('node:fs');
const { basename } = require('node:path');
process.stdout.write(JSON.stringify({name: basename(process.argv[1]), args: process.argv.slice(2), input: readFileSync(0, 'utf8')}));
`,
  );
  const result = execFileSync(executable, ["build", "a path with spaces", "", "it's quoted"], {
    input: "release\n",
    encoding: "utf8",
    timeout: 5_000,
  });
  expect(JSON.parse(result)).toEqual({
    name: "pnpm",
    args: ["build", "a path with spaces", "", "it's quoted"],
    input: "release\n",
  });
});
