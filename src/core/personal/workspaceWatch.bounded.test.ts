import {
  mkdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { compilePersonalModule } from "./compiler";
import { WorkspaceWatch } from "./workspaceWatch";

/**
 * Issue #3619, checked on the real watch for every sequence of up to two of
 * the changes below, each followed by its folder event:
 *
 * 1. A change to a file a panel's build can read, or to a file of the person's
 *    own runbooks, looks at the panels again.
 * 2. A folder event that changes neither does not.
 *
 * Which rule a change falls under is typed beside it, and the compiler
 * confirms it for every change to the clock panel's own code.
 */
const folder = vi.hoisted(() => ({ changed: null as ((path: string | null) => void) | null }));
vi.mock("../treeWatch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../treeWatch")>()),
  watchTree: (_dir: string, changed: (path: string | null) => void) => {
    folder.changed = changed;
    return { close: () => {}, on: () => {} };
  },
}));

const SAVED_AT = new Date("2026-12-01T09:00:00Z");
const module = (value: string) => `export const value = "${value}";\n`;

let dir: string;
const at = (path: string) => join(dir, path);

function save(path: string, text: string): void {
  const before = statSync(at(path), { throwIfNoEntry: false })?.ctimeMs;
  mkdirSync(dirname(at(path)), { recursive: true });
  do {
    writeFileSync(at(path), text);
    utimesSync(at(path), SAVED_AT, SAVED_AT);
    // Linux before 6.13 stamps every write in one clock tick with the same time.
  } while (statSync(at(path)).ctimeMs === before);
}

function flip(path: string, turn: number): void {
  save(path, module(`${turn}`));
}

function swap(a: string, b: string): void {
  renameSync(at(a), at("swapping"));
  renameSync(at(b), at(a));
  renameSync(at("swapping"), at(b));
}

function point(link: string, target: string): void {
  unlinkSync(at(link));
  symlinkSync(target, at(link));
}

const PANEL = `
import { value as helper } from "./helper";
import { value as hidden } from "./.hidden";
import { value as linked } from "./linked";
import { value as folder } from "./folder/code";
import { value as either } from "./either";
export default () => helper + hidden + linked + folder + either;
`;

const runbook = (id: string, version: string) =>
  JSON.stringify({ id, name: id, description: "Reading.", version, panels: ["reading"] });

function addRunbook(id: string): void {
  save(`runbooks/${id}/runbook.json`, runbook(id, "0"));
  save(`runbooks/${id}/reading/panel.tsx`, PANEL);
}

type Change = { name: string; make: (turn: number) => void };

const CODE_CHANGES: Change[] = [
  { name: "the panel is saved", make: (turn) => save("clock/panel.tsx", `${PANEL}//${turn}`) },
  { name: "a save keeps size and time", make: (turn) => flip("clock/helper.ts", turn) },
  { name: "a hidden file is saved", make: (turn) => flip("clock/.hidden.ts", turn) },
  { name: "two files trade names", make: () => swap("clock/helper.ts", "clock/linked-a.ts") },
  { name: "two folders trade names", make: () => swap("clock/folder-a", "clock/folder-b") },
  {
    name: "a link to a file moves",
    make: (turn) => point("clock/linked.ts", turn === 1 ? "linked-b.ts" : "linked-a.ts"),
  },
  {
    name: "a link to a folder moves",
    make: (turn) => point("clock/folder", turn === 1 ? "folder-b" : "folder-a"),
  },
  {
    name: "a file is added ahead of another",
    make: (turn) => save("clock/either.tsx", module(`ahead ${turn}`)),
  },
  {
    name: "a card view is added",
    make: (turn) => save(`clock/cards/note-${turn}.tsx`, module("card")),
  },
];

const PANEL_CHANGES: Change[] = [
  ...CODE_CHANGES,
  {
    name: "the manifest is saved",
    make: (turn) => save("clock/manifest.json", `{"title":"${turn}"}`),
  },
  { name: "a panel is added", make: (turn) => save(`added-${turn}/panel.tsx`, PANEL) },
  {
    name: "a panel is removed",
    make: (turn) => rmSync(at(`spare-${turn}`), { recursive: true }),
  },
  {
    name: "a panel is renamed",
    make: (turn) =>
      renameSync(at(turn === 1 ? "board" : "renamed"), at(turn === 1 ? "renamed" : "board")),
  },
  {
    name: "a runbook's panel is saved",
    make: (turn) => save("runbooks/desk/reading/panel.tsx", `${PANEL}//${turn}`),
  },
  {
    name: "a runbook.json is saved",
    make: (turn) => save("runbooks/desk/runbook.json", runbook("desk", `${turn}`)),
  },
  { name: "a runbook with a panel is added", make: (turn) => addRunbook(`added-${turn}`) },
  {
    name: "a runbook with a panel is removed",
    make: (turn) => rmSync(at(`runbooks/spare-${turn}`), { recursive: true }),
  },
];

const OTHER_EVENTS: Change[] = [
  { name: "a file is only read", make: () => {} },
  { name: "a hidden folder's file is saved", make: (turn) => flip(".claude/skill/a.js", turn) },
  { name: "a folder of notes is saved", make: (turn) => flip("notes/today.md", turn) },
  { name: "a file beside the panels is saved", make: (turn) => flip("AGENTS.md", turn) },
  { name: "a panel's package is saved", make: (turn) => flip("clock/node_modules/a.js", turn) },
  { name: "a file outside is saved", make: (turn) => save(`../outside/${turn}.txt`, "outside") },
];

const CHANGES = [
  ...PANEL_CHANGES.map((change) => ({ ...change, looks: 1 })),
  ...OTHER_EVENTS.map((change) => ({ ...change, looks: 0 })),
];

function freshWorkspace(): void {
  dir = join(realpathSync(scratchDir("infinitary-workspace-watch-")), "personal");
  save("clock/panel.tsx", PANEL);
  save("clock/manifest.json", `{"title":"0"}`);
  save("clock/helper.ts", module("h"));
  save("clock/.hidden.ts", module("."));
  save("clock/linked-a.ts", module("a"));
  save("clock/linked-b.ts", module("b"));
  save("clock/folder-a/code.ts", module("c"));
  save("clock/folder-b/code.ts", module("d"));
  save("clock/either.ts", module("e"));
  symlinkSync("linked-a.ts", at("clock/linked.ts"));
  symlinkSync("folder-a", at("clock/folder"));
  save("../outside/0.txt", "outside");
  symlinkSync("../../outside", at("clock/outside"));
  for (const id of ["board", "spare-1", "spare-2"]) save(`${id}/panel.tsx`, PANEL);
  for (const id of ["desk", "spare-1", "spare-2"]) addRunbook(id);
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function started() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let looks = 0;
  const watch = new WorkspaceWatch({
    options: { workspaceDir: dir, debounceMs: 1, pollMs: 0 },
    log: () => {},
    enabled: true,
    disposed: false,
    refresh: async () => {
      looks += 1;
    },
  });
  watch.lastFingerprint = await watch.workspaceFingerprint();
  watch.startWatching();
  const compared = vi.spyOn(watch, "workspaceFingerprint");
  return {
    async looksAfterEvent(): Promise<number> {
      looks = 0;
      compared.mockClear();
      folder.changed?.(null);
      await vi.advanceTimersByTimeAsync(1);
      const seen = await compared.mock.results[0]?.value;
      await Promise.resolve();
      if (looks > 0) watch.lastFingerprint = seen ?? (await watch.workspaceFingerprint());
      return looks;
    },
  };
}

describe("a folder event in the personal workspace", () => {
  it.each(CODE_CHANGES)("counts as a panel's: $name changes its build", async ({ make }) => {
    freshWorkspace();
    const build = async () =>
      (
        await compilePersonalModule({
          extensionId: "clock",
          extensionDir: at("clock"),
          kind: "panel",
          cacheRoot: join(dir, "../cache"),
        })
      ).hash;
    const before = await build();
    make(1);
    expect(await build()).not.toBe(before);
  });

  it.each(CHANGES)("first $name, then nothing or any change", async (first) => {
    for (const second of [null, ...CHANGES]) {
      freshWorkspace();
      const watch = await started();
      first.make(1);
      expect(await watch.looksAfterEvent(), first.name).toBe(first.looks);
      if (second) {
        second.make(second.name === first.name ? 2 : 1);
        expect(await watch.looksAfterEvent(), `${first.name}, then ${second.name}`).toBe(
          second.looks,
        );
      }
    }
  });
});
