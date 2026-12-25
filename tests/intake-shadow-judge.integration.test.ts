/**
 * judge.mjs run for real against a stand-in Claude Code (docs/outside-intake.md, "Every answer that
 * fits"). The intent is INF-17917: an issue two answers fit is held on GitHub, which holds only
 * while the judge names each issue's answers from its own group's readings, and while a judge that
 * failed leaves no answers the gate could take for a finished batch's.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

/**
 * Runs the judge over groups of issue numbers. The stand-in names one answer for every issue whose
 * reading it finds, and stops with an error once it finds the reading of `failsAt`.
 */
function judge(groups: number[][], { failsAt }: { failsAt?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "intake-judge-"));
  dirs.push(dir);
  const file = (name: string) => join(dir, name);
  writeFileSync(
    file("stand-in.mjs"),
    `import { appendFileSync, readFileSync } from "node:fs";
const read = JSON.parse(readFileSync(".intake-shadow/digests.json", "utf8")).items.map((i) => i.number);
appendFileSync(${JSON.stringify(file("read.jsonl"))}, JSON.stringify(read) + "\\n");
if (read.includes(${failsAt ?? 0})) process.exit(1);
const items = read.map((number) => ({ number, answers: [{ answer: "bug-first" }], looked: ["src"] }));
console.log(JSON.stringify({ type: "result", num_turns: 1, result: JSON.stringify({ items }) }));\n`,
  );
  writeFileSync(
    file("claude"),
    `#!/bin/sh\ncat >/dev/null\nexec "${process.execPath}" "${file("stand-in.mjs")}"\n`,
    { mode: 0o755 },
  );
  writeFileSync(
    file("to-judge.json"),
    JSON.stringify({ groups: groups.map((group) => group.map((number) => ({ number }))) }),
  );
  const args = ["--groups", file("to-judge.json"), "--cwd", file("checkout")];
  args.push("--home", file("home"), "--claude", file("claude"));
  args.push("--out", file("answers.json"), "--usage", file("usage-judge-1"));
  const ran = spawnSync(process.execPath, ["scripts/intake/shadow/judge.mjs", ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, CLAUDE_CODE_OAUTH_TOKEN: "plan-token" },
  });
  const text = (name: string) => (existsSync(file(name)) ? readFileSync(file(name), "utf8") : null);
  return {
    status: ran.status,
    read: (text("read.jsonl") ?? "")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as number[]),
    answers: JSON.parse(text("answers.json") ?? "null") as { items: { number: number }[] } | null,
    usage: [1, 2, 3].filter((n) => existsSync(file(`usage-judge-1-${n}.json`))),
  };
}

describe("judge.mjs", () => {
  it("gives each group a judge that reads that group alone, and keeps every group's answers", () => {
    const ran = judge([[330, 350], [412]]);
    expect(ran.status).toBe(0);
    expect(ran.read).toEqual([[330, 350], [412]]);
    expect(ran.answers!.items.map((item) => item.number)).toEqual([330, 350, 412]);
    expect(ran.usage).toEqual([1, 2]);
  });

  it("leaves no answers when one group's judge fails, so the gate answers none of the batch", () => {
    const ran = judge([[330, 350], [412], [433]], { failsAt: 412 });
    expect(ran.status).not.toBe(0);
    expect(ran.answers).toBeNull();
    expect(ran.read).toEqual([[330, 350], [412]]);
  });

  it("starts no judge for a batch with nothing to judge, and leaves an empty list of answers", () => {
    const ran = judge([]);
    expect(ran).toEqual({ status: 0, read: [], answers: { items: [] }, usage: [] });
  });
});
