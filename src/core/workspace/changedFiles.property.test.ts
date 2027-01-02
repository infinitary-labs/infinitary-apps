import {
  chmodSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { pickFrom, seededRandom } from "../../../tests/helpers/seededRandom";
import { CHANGE_DIFF, changedFiles, describedFiles } from "./changedFiles";
import { filePatch, hunksOf, linesPage } from "./fileLines";
import { git } from "./git";
import { countChangeLines } from "./lineCount";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
vi.setConfig({ testTimeout: 60_000 });

// The rule (docs/card-authoring.md, "Reading a change's lines"): the files a card's change opens
// add up to the count on the card, and the lines each file shows are as many as it says. Each case
// is one commit on a history of seeded edits: files added, edited, deleted, renamed, made runnable
// or swapped for a picture, some marked generated, some with Windows ends or no last line break,
// under names with spaces, quotes, glob signs and other alphabets.

const SEED = 0x25960;
const CASES = 8;
const NAMES = [
  "src/total.ts",
  "src/a name with spaces.md",
  'src/"quoted".txt',
  "src/[glob]*.ts",
  ":(top)odd.txt",
  "größe/大小.txt",
  "made/table.gen.ts",
  "made/other.gen.ts",
  "deep/er/still/file.py",
  "-dash.txt",
] as const;
const PICTURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]);

it(`the files of each of ${CASES} seeded changes add up to its count, and to the lines they show`, async () => {
  const next = seededRandom(SEED);
  const repo = scratchDir("infinitary-changed-files-");
  const commit = async () => {
    await git(repo, ["add", "--all"]);
    await git(repo, ["commit", "--allow-empty", "--quiet", "-m", "edit"]);
    return git(repo, ["rev-parse", "HEAD"]);
  };
  await git(repo, ["init", "--quiet"]);
  for (const [key, value] of [
    ["user.name", "Test"],
    ["user.email", "test@example.com"],
    ["core.autocrlf", "false"],
    ["commit.gpgsign", "false"],
  ] as const)
    await git(repo, ["config", key, value]);
  const words = () =>
    Array.from({ length: 1 + Math.floor(next() * 40) }, () =>
      pickFrom(next, ["one", "two", "", "@@ -1 +1 @@", "--- a/x", "diff --git", "\\ No newline"]),
    );
  const write = (name: string) => {
    mkdirSync(dirname(join(repo, name)), { recursive: true });
    const ends = pickFrom(next, ["\n", "\n", "\r\n"]);
    writeFileSync(
      join(repo, name),
      next() < 0.15 ? PICTURE : words().join(ends) + (next() < 0.3 ? "" : ends),
    );
  };
  writeFileSync(join(repo, ".gitattributes"), "*.gen.ts linguist-generated\n");
  for (const name of NAMES.slice(0, 7)) write(name);
  let base = await commit();
  const seen = { renamed: 0, deleted: 0, added: 0, noLines: 0, generated: 0 };
  for (let at = 0; at < CASES; at += 1) {
    const here = () =>
      readdirSync(repo, { recursive: true, encoding: "utf8" }).filter(
        (path) => !path.startsWith(".git") && statSync(join(repo, path)).isFile(),
      );
    for (let edit = 0; edit < 6; edit += 1) {
      const path = pickFrom(next, here());
      const way = next();
      if (way < 0.5) write(pickFrom(next, NAMES));
      else if (way < 0.65 && here().length > 3) rmSync(join(repo, path));
      else if (way < 0.85) renameSync(join(repo, path), join(repo, `moved ${at}-${edit}.txt`));
      else chmodSync(join(repo, path), 0o755);
    }
    const head = await commit();
    const [files, counted, names, total] = await Promise.all([
      changedFiles(repo, base, head),
      countChangeLines(repo, base, head),
      // Git's own list of names, asked apart.
      git(repo, ["diff", "--name-only", "-M", "-z", base, head], { trim: false }),
      // And its own total, in the words it ends a summary with.
      git(repo, ["diff", "--shortstat", ...CHANGE_DIFF, base, head]),
    ]);
    const [shown, patches] = await Promise.all([
      describedFiles(repo, files, (path) => path),
      Promise.all(files.map((file) => file.lines && filePatch(repo, base, head, file))),
    ]);
    const sum = (of: typeof shown) => ({
      added: of.reduce((total, file) => total + file.added, 0),
      deleted: of.reduce((total, file) => total + file.deleted, 0),
    });
    const made = sum(shown.filter((file) => file.generated));
    expect(sum(shown.filter((file) => !file.generated))).toEqual({
      added: counted.added,
      deleted: counted.deleted,
    });
    expect(made).toEqual(counted.generated ?? { added: 0, deleted: 0 });
    const said = (word: string) => Number(new RegExp(`(\\d+) ${word}`).exec(total)?.[1] ?? 0);
    expect(sum(shown)).toEqual({ added: said("insertion"), deleted: said("deletion") });
    // Every path once, the written ones first, each group in order.
    const order = shown.map((file) => `${file.generated ? 1 : 0}${file.path}`);
    expect(order).toEqual([...new Set(order)].sort());
    expect(shown.map((file) => file.path).sort()).toEqual(names.split("\0").filter(Boolean).sort());
    for (const [place, file] of files.entries()) {
      const one = shown[place];
      if (one?.generated) seen.generated += 1;
      if (one?.change === "renamed") seen.renamed += 1;
      if (one?.change === "deleted") seen.deleted += 1;
      if (one?.change === "added") seen.added += 1;
      if (!file.lines) {
        seen.noLines += 1;
        continue;
      }
      const lines = linesPage(hunksOf(patches[place] ?? ""), 0).hunks.flatMap((hunk) => hunk.lines);
      expect(
        {
          added: lines.filter((line) => line.kind === "added").length,
          deleted: lines.filter((line) => line.kind === "deleted").length,
        },
        file.path,
      ).toEqual(file.lines);
    }
    base = head;
  }
  // The seed reaches each kind of file, so the rule is tried on them, not skipped.
  for (const [kind, count] of Object.entries(seen)) expect(count, kind).toBeGreaterThan(0);
});
