import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { removePastRefusals } from "./removePastRefusals";

/**
 * INF-18864: a purge deletes everything beside a folder that refuses removal
 * and answers what refused. Node's recursive `rm` answers at the first refusal
 * with its other deletes still running, so one took the file written next.
 *
 * Rule: once it answers, a file is left only in a folder that refuses, a
 * folder only where its own parent refuses or it still holds something, and
 * the answer names every folder that refused.
 *
 * A bounded check: every set of a kept folder's seven folders, three deep,
 * each read-only as a changed permission leaves it.
 */
const FOLDERS = ["", "cards", "evidence", "evidence/rounds", "scratch", "scratch/a", "scratch/a/b"];
const SETS = Array.from({ length: 2 ** FOLDERS.length }, (_, set) =>
  FOLDERS.filter((_, place) => set & (1 << place)),
);

const parentOf = (folder: string) => (dirname(folder) === "." ? "" : dirname(folder));

it("deletes past every set of folders that refuse, and has nothing left to do once it answers", async () => {
  const root = join(scratchDir("infinitary-past-refusals-"), "HUL-1");
  const at = (folder: string) => join(root, folder);
  for (const refusing of SETS) {
    for (const folder of FOLDERS) {
      mkdirSync(at(folder), { recursive: true });
      writeFileSync(join(at(folder), "build.log"), "48 rivets\n");
    }
    for (const folder of refusing) chmodSync(at(folder), 0o500);
    const refusals = await removePastRefusals(root);
    const files = FOLDERS.filter((folder) => existsSync(join(at(folder), "build.log")));
    const folders = FOLDERS.filter((folder) => existsSync(at(folder)));
    for (const folder of refusing) chmodSync(at(folder), 0o700);

    const stays = (folder: string): boolean =>
      refusing.includes(folder) ||
      (folder !== "" && refusing.includes(parentOf(folder))) ||
      FOLDERS.some((inner) => inner !== "" && parentOf(inner) === folder && stays(inner));
    const words = refusing.join(", ");
    expect(files, words).toEqual(refusing);
    expect(folders, words).toEqual(FOLDERS.filter(stays));
    const said = refusals.map((refusal) => (refusal as Error).message);
    expect(
      FOLDERS.filter((folder) => said.some((m) => m.includes(join(at(folder), "build.log")))),
      words,
    ).toEqual(refusing);
  }
  expect(await removePastRefusals(root)).toEqual([]);
  expect(existsSync(root)).toBe(false);
  expect(await removePastRefusals(root)).toEqual([]);
});
