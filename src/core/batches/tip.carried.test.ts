import { execFileSync } from "node:child_process";
import type { BatchChange, BatchMember } from "@shared/batches";
import { describe, expect, it, vi } from "vitest";
import { AT, change, type Host, host, outsidePull, run } from "../../../tests/helpers/combineHost";
import { combine } from "./combine";
import { recommitted } from "./recommitted";
import { membersOf, movedOnto, standingTip, type TipMember, type WaitingTip } from "./tip";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Integration budget (docs/test-cohorts/waiting-batch-tip.md): real git in one project.
vi.setConfig({ testTimeout: 10_000 });

// Intent: INF-25861's approved plan, from the captain's "whatever the branch has is the source of
// truth for what's in the batch", and what it found on Jan 1, 2027: of 74 changes on the kept
// branch the 57th was replaced by a newer version, and 15 of the 17 behind it came off with it.
// "A change that leaves takes along only changes whose record names it; one that no longer merges
// cleanly comes off alone; outside pull requests are merged again; a withdrawn change's work never
// goes out; no revert commit."

type Commit = { files: Record<string, string>; on: string | number; also?: string };

/** Commits `made` in one git process, each on a commit or on the place of an earlier one of them. */
function commits(at: Host, made: readonly Commit[]): string[] {
  const lines = made.flatMap(({ files, on, also }, index) => [
    `commit refs/heads/made-${index}`,
    `mark :${index + 1}`,
    "committer Ada Crew <ada@example.com> 1700000000 +0000",
    "data 4",
    "work",
    `from ${typeof on === "number" ? `:${on + 1}` : on}`,
    ...(also ? [`merge ${also}`] : []),
    ...Object.entries(files).flatMap(([path, text]) => [
      `M 100644 inline ${path}`,
      `data ${Buffer.byteLength(text)}`,
      text,
    ]),
    "",
  ]);
  const marks = run(at.home, "rev-parse", "--absolute-git-dir").concat("/made-marks");
  execFileSync(
    "git",
    ["-C", at.home, "fast-import", "--quiet", "--force", `--export-marks=${marks}`],
    { input: lines.join("\n"), stdio: ["pipe", "pipe", "pipe"] },
  );
  const named = new Map(
    execFileSync("cat", [marks])
      .toString()
      .trim()
      .split("\n")
      .map((line) => line.split(" ") as [string, string]),
  );
  return made.map((_, index) => named.get(`:${index + 1}`) as string);
}

const file = (name: string) => ({ [`src/${name}.ts`]: `export const ${name} = 1;\n` });

type Waits = {
  name: string;
  files?: Record<string, string>;
  names?: readonly string[];
  /** A reviewed pull request, which a batch merges whole. */
  outside?: true;
} & Partial<Pick<BatchChange, "after" | "base">>;

/**
 * A tip of `waits` on the default branch, each change one commit there and one of its own on the
 * default branch, or, where it `names` changes, on a batch version that carried those.
 */
function tipOf(at: Host, waits: readonly Waits[]) {
  const main = run(at.home, "rev-parse", "origin/main");
  const filesOf = ({ name, files }: Waits) => files ?? file(name);
  const of = (name: string) => waits.findIndex((one) => one.name === name);
  const carried = commits(
    at,
    waits.map(({ names = [] }) => ({
      files: Object.assign({}, ...names.map((name) => filesOf(waits[of(name)] as Waits))),
      on: main,
    })),
  );
  const heads = commits(
    at,
    waits.map((one, index) => ({
      files: filesOf(one),
      on: one.names ? (carried[index] as string) : main,
    })),
  );
  const onTip = commits(
    at,
    waits.map((one, index) => ({
      files: filesOf(one),
      on: index === 0 ? main : index - 1,
      ...(one.outside ? { also: heads[index] as string } : {}),
    })),
  );
  const members = waits.map(({ name, names, after, base, outside }, index): TipMember => {
    const member: BatchMember = {
      taskId: name,
      branch: `inf/${name}`,
      head: heads[index] as string,
      title: `feat: ${name}`,
      body: "",
      at: index,
      commit: onTip[index] as string,
      ...(after ? { after } : {}),
      ...(base ? { base } : {}),
      ...(outside ? { fork: "ada/meter", number: 7 } : {}),
      ...(names
        ? {
            onBatch: {
              head: carried[index] as string,
              members: names.map((taskId) => ({ taskId, head: heads[of(taskId)] as string })),
            },
          }
        : {}),
    };
    return { key: `${name} ${member.head}`, member };
  });
  return { main, tip: { onto: main, members } satisfies WaitingTip };
}

const waitingOf = (tip: WaitingTip, left: readonly string[] = []) =>
  new Map(
    tip.members
      .filter(({ member }) => !left.includes(member.taskId))
      .map(({ key, member }) => {
        const { commit: _commit, ...change } = member;
        return [member.taskId, { change, key }] as const;
      }),
  );
const names = (tip: WaitingTip | undefined) => tip && membersOf(tip).map(({ taskId }) => taskId);
const headOf = (tip: WaitingTip) => membersOf(tip).at(-1)?.commit ?? tip.onto;
const filesAt = (at: Host, tip: WaitingTip) =>
  run(at.home, "ls-tree", "-r", "--name-only", headOf(tip)).split("\n");
const without = (at: Host, tip: WaitingTip, left: readonly string[]) =>
  standingTip(at.home, tip, tip.onto, waitingOf(tip, left), () => true, AT);

describe("the kept branch as a change leaves it or what lies beneath it moves", () => {
  it("keeps 14 of the 17 behind the 57th of 74 in their place as a newer version of it comes", async () => {
    const at = host();
    const rebuilt = [60, 65, 70];
    const all = Array.from({ length: 74 }, (_, index) => `change${index + 1}`);
    const { main, tip } = tipOf(
      at,
      all.map((name, index) => ({
        name,
        ...(rebuilt.includes(index + 1) ? { names: ["change57"] } : {}),
      })),
    );
    const waiting = waitingOf(tip);
    const replaced = waiting.get("change57") as { change: BatchChange; key: string };
    waiting.set("change57", { change: { ...replaced.change, head: main }, key: "newer" });

    const left = ["change57", ...rebuilt.map((place) => `change${place}`)];
    const stood = await standingTip(at.home, tip, main, waiting, () => true, AT);
    expect(names(stood)).toEqual(all.filter((name) => !left.includes(name)));
    const gone = left.map((name) => `src/${name}.ts`);
    expect(filesAt(at, stood).filter((path) => gone.includes(path))).toEqual([]);
    expect(filesAt(at, stood)).toHaveLength(2 + 70);
    // One commit for each change and no other, so nothing that left is in the branch's history.
    expect(run(at.home, "rev-list", "--count", `${main}..${headOf(stood)}`)).toBe("70");
  });

  it("takes off one that no longer merges cleanly alone, and one that would lose an edit alone", async () => {
    const at = host();
    const { tip } = tipOf(at, [
      { name: "first", files: { "src/shared.ts": "first\n", "src/same.ts": "same\n" } },
      { name: "clashes", files: { "src/shared.ts": "clashes\n" } },
      { name: "between" },
      { name: "alike", files: { "src/same.ts": "same\n", ...file("alike") } },
      { name: "last" },
    ]);
    const stood = await without(at, tip, ["first"]);
    expect(names(stood)).toEqual(["between", "last"]);
    expect(filesAt(at, stood)).toEqual(expect.arrayContaining(["src/between.ts", "src/last.ts"]));
    expect(filesAt(at, stood)).toHaveLength(2 + 2);
  });

  it("takes along what was built on it, stacked on it or rebuilt over that, and no other", async () => {
    const at = host();
    const { tip } = tipOf(at, [
      { name: "first" },
      { name: "built", after: "first" },
      { name: "stacked", base: "inf/built" },
      { name: "rebuilt", names: ["stacked"] },
      { name: "other" },
      { name: "over", names: ["other"] },
    ]);
    expect(names(await without(at, tip, ["first"]))).toEqual(["other", "over"]);
  });

  it("merges a reviewed pull request again in its place", async () => {
    const at = host();
    const { tip } = tipOf(at, [
      { name: "first" },
      { name: "second" },
      { name: "outside", outside: true },
      { name: "last" },
    ]);
    const stood = await without(at, tip, ["first"]);
    expect(names(stood)).toEqual(["second", "outside", "last"]);
    const [second, outside] = membersOf(stood);
    expect(run(at.home, "show", "-s", "--format=%P", outside?.commit ?? "")).toBe(
      `${second?.commit} ${outside?.head}`,
    );
    expect(filesAt(at, stood)).not.toContain("src/first.ts");
  });

  // Every start reads the commits a combine or a carry wrote, whichever came first.
  it("writes again each commit byte for byte as the batch's own combine wrote it, in one git process", async () => {
    const at = host();
    const made = (name: string, title: string, body: string) => ({
      ...change(at, { taskId: name, title, files: file(name), approvedAt: 1_000 }),
      body,
    });
    // A host's own web editor keeps a name as typed, and git drops some of what stands at its ends.
    const first = made(
      "first",
      "feat(first): größer als vorher",
      "Two lines,\n\n“quotes” 終わり\n",
    );
    const typed = execFileSync(
      "git",
      ["-C", at.work, "hash-object", "-w", "-t", "commit", "--stdin"],
      {
        input: `${run(at.work, "cat-file", "commit", first.head).replace("author Ada Crew <ada@example.com>", "author , Zoë Crew, Jr. <zoe@meter-lab.dev>")}\n`,
        encoding: "utf8",
      },
    ).trim();
    run(at.work, "push", "--force", "origin", `${typed}:refs/heads/${first.branch}`);
    const changes = [
      { ...first, head: typed },
      made("second", "feat(second): no words", ""),
      outsidePull(at).change,
    ];
    const { base, head, members } = await combine({
      ...{ repoDir: at.home, defaultBranch: "main", at: AT, changes },
    });
    expect(members).toHaveLength(3);
    expect(members[0]?.credit?.author.name).toBe(", Zoë Crew, Jr.");
    for (const credited of [true, false]) {
      const again = await recommitted({
        ...{ repoDir: at.home, onto: base, at: AT, keep: "refs/infinitary/test/again" },
        members: members.map(({ credit, ...member }) =>
          credited && credit ? { ...member, credit } : member,
        ),
      });
      expect(again.at(-1)?.commit).toBe(head);
      expect(again.map(({ commit }) => commit)).toEqual(members.map(({ commit }) => commit));
    }
    expect(run(at.home, "rev-parse", "refs/infinitary/test/again")).toBe(head);
  });

  it("goes onto a newer version beneath it with every change that still merges, rebuilt ones too", async () => {
    const at = host();
    const { main, tip } = tipOf(at, [
      { name: "first" },
      { name: "clashes", files: { "src/shared.ts": "clashes\n" } },
      { name: "rebuilt", names: ["first"] },
      { name: "outside", outside: true },
      { name: "over", names: ["clashes"] },
      { name: "last" },
    ]);
    // The open batch's version written again: it holds none of the commits of the one before it.
    const [before, after] = commits(at, [
      { files: { "src/open.ts": "open\n" }, on: main },
      { files: { "src/open.ts": "open\n", "src/shared.ts": "landed\n" }, on: main },
    ]) as [string, string];
    const on = (await movedOnto(at.home, tip, before, AT))?.tip as WaitingTip;
    expect(names(on)).toHaveLength(6);
    const moved = await movedOnto(at.home, on, after, AT);
    expect(moved?.changed).toBe(true);
    expect(names(moved?.tip)).toEqual(["first", "rebuilt", "outside", "last"]);
    expect(filesAt(at, moved?.tip as WaitingTip)).toHaveLength(2 + 2 + 4);
  });
});
