import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { appPathsFor } from "../paths";
import { git } from "./git";
import { WorkspaceService } from "./workspaceService";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

afterEach(() => vi.unstubAllEnvs());

it("counts only the net edits above the batch version the offered change rebuilt on (INF-8062 finding 3)", async () => {
  const workspace = new WorkspaceService(appPathsFor(scratchDir("infinitary-change-lines-")));
  const repo = await workspace.ensureDefaultRepo();
  const commit = async (title: string) => {
    await git(repo, ["add", "--all"]);
    await git(repo, ["commit", "-m", title]);
    return git(repo, ["rev-parse", "HEAD"]);
  };
  await git(repo, ["switch", "-c", "infinitary-batch/exports"]);
  writeFileSync(join(repo, "dates.csv"), "month,total\nNovember,47\n");
  const earlierBatch = await commit("feat(export): add month totals");
  writeFileSync(join(repo, "export.yml"), "format: csv\ndecimal: point\n");
  const batch = await commit("feat(export): describe the export format");
  await git(repo, ["switch", "-c", "inf/dates-export"]);
  writeFileSync(join(repo, "dates.csv"), "month,total\nNovember,47\nDecember,51\n");
  const approvedPart = await commit("feat(export): add December totals");
  writeFileSync(join(repo, "export.yml"), "format: csv\ndecimal: comma\n");
  const offered = await commit("fix(export): use comma decimals");

  await git(repo, ["switch", "infinitary-batch/exports"]);
  writeFileSync(join(repo, "legend.csv"), "month,label\nNovember,Nov\nDecember,Dec\n");
  const laterBatch = await commit("feat(export): add a month legend");

  expect(
    await workspace.changeLines(repo, offered, undefined, undefined, [
      laterBatch,
      earlierBatch,
      batch,
    ]),
  ).toEqual({ base: batch, added: 2, deleted: 1 });

  expect(await workspace.changeLines(repo, offered, approvedPart, undefined, [batch])).toEqual({
    base: approvedPart,
    added: 1,
    deleted: 1,
  });
});

it("counts lines in files .gitattributes marks generated apart from the written ones (INF-10718 finding 5)", async () => {
  const workspace = new WorkspaceService(appPathsFor(scratchDir("infinitary-change-lines-")));
  const repo = await workspace.ensureDefaultRepo();
  const commit = async (title: string) => {
    await git(repo, ["add", "--all"]);
    await git(repo, ["commit", "-m", title]);
    return git(repo, ["rev-parse", "HEAD"]);
  };
  writeFileSync(join(repo, ".gitattributes"), "locales/*.strings linguist-generated\n");
  writeFileSync(join(repo, "greeting.ts"), 'export const hello = "Hello";\n');
  writeFileSync(join(repo, "old name.strings"), '"hello" = "Hello";\n"bye" = "Bye";\n');
  await commit("feat(words): greet in English");
  const base = await git(repo, ["rev-parse", "HEAD"]);

  await git(repo, ["switch", "-c", "inf/greet-in-french"]);
  writeFileSync(
    join(repo, "greeting.ts"),
    'export const hello = "Hello";\nexport const bonjour = "Bonjour";\n',
  );
  // The change itself marks the folder it regenerates.
  writeFileSync(
    join(repo, ".gitattributes"),
    "locales/*.strings linguist-generated\nlocales/** linguist-generated\n",
  );
  const { mkdirSync, renameSync } = await import("node:fs");
  mkdirSync(join(repo, "locales"));
  writeFileSync(join(repo, "locales", "fr.strings"), '"hello" = "Bonjour";\n"bye" = "Salut";\n');
  // A generated file moved under a name with a space keeps its own path.
  renameSync(join(repo, "old name.strings"), join(repo, "locales", "en strings.strings"));
  const offered = await commit("feat(words): greet in French");

  expect(await workspace.changeLines(repo, offered)).toEqual({
    base,
    added: 2,
    deleted: 0,
    generated: { added: 2, deleted: 0 },
  });
});

// INF-12199: a review's brief names the commit its change is read from, and a brief whose words
// changed is served again, so a later read of the same version must name the same commit.
it("counts from the same commit at a later time, on a version that carried the change's earlier version", async () => {
  const workspace = new WorkspaceService(appPathsFor(scratchDir("infinitary-change-lines-")));
  const repo = await workspace.ensureDefaultRepo();
  const commit = async (title: string, file: string, text: string) => {
    writeFileSync(join(repo, file), text);
    await git(repo, ["add", "--all"]);
    await git(repo, ["commit", "-m", title]);
    return git(repo, ["rev-parse", "HEAD"]);
  };
  await git(repo, ["switch", "-c", "infinitary-batch/exports"]);
  await commit("feat(export): add month totals", "dates.csv", "month,total\n");
  const batch = await commit("feat(export): add a legend", "legend.csv", "month,label\n");
  await git(repo, ["switch", "-c", "inf/legend"]);
  const offered = await commit("fix(export): name the unit", "unit.csv", "unit\nkWh\n");
  const counted = async (at: string) => {
    vi.stubEnv("GIT_AUTHOR_DATE", at);
    vi.stubEnv("GIT_COMMITTER_DATE", at);
    return workspace.changeLines(
      repo,
      offered,
      undefined,
      undefined,
      [batch],
      [{ version: batch, changes: 2, places: [1] }],
    );
  };
  const first = await counted("2026-12-01T09:00:00Z");
  // The legend, which the change's earlier version added, and the unit file.
  expect(first).toMatchObject({ added: 3, deleted: 0 });
  expect(await counted("2026-12-02T09:00:00Z")).toEqual(first);
});
