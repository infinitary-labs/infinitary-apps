/**
 * GitHub closing the issues a release already fixed or an older open one covers, and when it stops
 * (docs/outside-intake.md, "Closed on GitHub", "Rechecked closes"). The rules come from the approved
 * plan's closing part (INF-20515, INF-20606): a close rests on facts read just before it, goes out
 * once, and two wrong in any 20 stop them all.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { settledLines } from "../scripts/intake/owed-items.mjs";
import { postsUntil } from "../scripts/intake/sending.mjs";
import {
  closesToRecheck,
  IN_A_ROW,
  MOST_WRONG,
  readWrongCloses,
  wrongCloses,
} from "../scripts/intake/settled-closes.mjs";
import { closesOnMain, postClosings, readClosings } from "../scripts/intake/shadow/close-post.mjs";
import { type Closing, decideClosing, type Find } from "../scripts/intake/shadow/closing.mjs";
import { readMetas } from "../scripts/intake/shadow/gate.mjs";
import {
  CLOSED_AS_SETTLED,
  CLOSED_WRONGLY,
  NEEDS_MAINTAINER,
  NEEDS_TRIAGE,
  PR_WELCOME,
  WAITING,
} from "../scripts/intake-labels.mjs";
import {
  CREWMATE,
  FILED,
  fakeGitHub,
  HOUR,
  type Issue,
  iso,
  project,
  scratch,
  untouched,
} from "./helpers/intakeGitHub";

const BOT = "github-actions[bot]";
const FIXED: Find = {
  number: 412,
  read: true,
  found: "fixed",
  files: [],
  why: [],
  reasons: [],
  commits: ["bdd943b1152d"],
  out: {
    release: {
      name: "v0.8.22",
      url: "https://github.com/infinitary-labs/infinitary-apps/releases/tag/v0.8.22",
      prerelease: false,
      publishedAt: iso(FILED),
    },
  },
};
const { commits: _commits, out: _out, ...rest } = FIXED;
const REPEATED: Find = { ...rest, found: "repeated", older: 243 };
const DIGEST = { number: 412, reading: "bug", odd: [], actAt: iso(FILED) };

const welcomed = (): Issue => ({
  ...untouched([PR_WELCOME, "from-app"]),
  comments: [{ login: BOT, type: "Bot", body: `${CREWMATE}\n\nWelcome.`, at: FILED + HOUR }],
});

type Row = {
  number: number;
  state: string;
  closed_at: string | null;
  labels?: { name: string }[];
};
/** One issue on GitHub beside the older one it may repeat and the issues GitHub closed before. */
function setUp(
  issue: Issue,
  {
    older = "open",
    before = [] as Row[],
    hook,
  }: { older?: string; before?: Row[]; hook?: (write: string) => Promise<void> } = {},
) {
  const api = fakeGitHub(issue, hook ? { before: hook } : {});
  const gh = {
    read: async (path: string) =>
      path.endsWith("/issues/243")
        ? { ...api.listed(), number: 243, state: older }
        : api.gh.read(path),
    readAll: async (path: string) =>
      path.includes("labels=")
        ? before
        : path.includes("/events")
          ? [{ event: "labeled", label: { name: CLOSED_AS_SETTLED }, created_at: iso(FILED) }]
          : api.gh.readAll(path),
  };
  return { ...api, gh: gh as never };
}
const decided = async (find: Find, gh: never) => {
  const metas = await readMetas(gh, [412, 243], { pulls: true });
  return decideClosing({ find, digest: DIGEST, meta: metas[412], older: metas[243] });
};
const closeWith = (
  api: ReturnType<typeof setUp>,
  closings: { find: Find; passed?: string }[],
  { now = FILED + 2 * HOUR, mainCloses = async () => true } = {},
) =>
  postClosings({
    github: api.github,
    gh: api.gh,
    ...project,
    closings: closings.map((each) => ({ ...each, digest: DIGEST })),
    mainCloses,
    now: () => now,
    pause: async () => {},
  });
const CLOSES = [`+${CLOSED_AS_SETTLED}`, "comment", "closed"];
const AGAIN = [{ name: CLOSED_AS_SETTLED }, { name: CLOSED_WRONGLY }];
/** One open again, and one a later fix closed after it was opened again. */
const WRONG: Row[] = [
  { number: 700, state: "open", closed_at: null },
  { number: 810, state: "closed", closed_at: iso(FILED + 900 * HOUR), labels: AGAIN },
];

describe("an issue that may close", () => {
  it.each([
    ["a welcomed issue a release fixed", welcomed, FIXED, "answered"],
    ["a welcomed issue an older one covers", welcomed, REPEATED, "duplicate"],
    ["a new bug a release fixed", () => untouched(["bug", "from-app"]), FIXED, "answered"],
  ] as const)("gets its reply once and closes: %s", async (_what, make, find, disposition) => {
    const issue = make();
    const api = setUp(issue);
    const { passed, body } = await decided(find, api.gh);
    const { outcomes, owed } = await closeWith(api, [{ find, passed }]);
    expect(outcomes).toEqual([{ number: 412, outcome: "closed", disposition, failed: false }]);
    expect(api.writes.slice(0, 3)).toEqual(CLOSES);
    expect(issue.comments.at(-1)!.body).toBe(body);
    expect(owed).toBe(false);
    // Started again, it finds the issue settled and writes nothing more.
    const writes = api.writes.length;
    await closeWith(api, [{ find, passed }]);
    expect(api.writes).toHaveLength(writes);
  });

  // A close that went wrong is a person's to read: no label of GitHub's, and nothing after it closes.
  it.each([
    ["comment", 502],
    ["closed", 500],
  ])("goes to the local round when the %s fails, and no other closes", async (fails, status) => {
    const issue = welcomed();
    const api = setUp(issue, {
      hook: async (write) => {
        if (write === fails) throw Object.assign(new Error("no"), { status });
      },
    });
    const { passed } = await decided(FIXED, api.gh);
    const { outcomes, owed } = await closeWith(api, [
      { find: FIXED, passed },
      { find: { ...FIXED, number: 413 }, passed },
    ]);
    expect(outcomes.map(({ outcome, failed }) => [outcome, failed])).toEqual([
      [`${fails === "closed" ? "mark" : "comment"} failed`, true],
      ["left open", true],
    ]);
    expect(issue.state).toBe("open");
    expect(issue.labels.has(NEEDS_MAINTAINER)).toBe(true);
    expect(issue.labels.has(CLOSED_AS_SETTLED)).toBe(false);
    expect(owed).toBe(true);
  });

  // The close landed, so no round would list the issue: its label is what counts it and names it for a recheck.
  it.each([
    ["for good", 9, { outcome: "closed", failed: true }, "left open"],
    ["once", 1, { outcome: "closed", failed: false }, "left open"],
  ])("keeps its label when a write after the close fails %s", async (_what, times, first, next) => {
    const issue = welcomed();
    let fails = times;
    const api = setUp(issue, {
      hook: async (write) => {
        if (write === "+duplicate" && fails-- > 0)
          throw Object.assign(new Error("no"), { status: 502 });
      },
    });
    const { passed } = await decided(REPEATED, api.gh);
    const { outcomes, owed } = await closeWith(api, [
      { find: REPEATED, passed },
      { find: REPEATED, passed },
    ]);
    expect(outcomes[0]).toMatchObject(first);
    expect(outcomes[1]!.outcome).toBe(next);
    expect(owed).toBe(false);
    expect(issue.state).toBe("closed");
    expect(issue.labels.has(CLOSED_AS_SETTLED)).toBe(true);
    expect(issue.labels.has(NEEDS_MAINTAINER)).toBe(false);
    expect(issue.labels.has("duplicate")).toBe(!first.failed);
    expect(api.writes.filter((write) => write === "comment")).toHaveLength(1);
  });

  it("is taken from the run's own files, and only when it may close", () => {
    const dir = join(scratch(), "closing");
    expect(readClosings(dir)).toEqual([]);
    mkdirSync(dir);
    const other = { ...FIXED, number: 90 };
    const decisions: Closing[] = [
      { number: 412, close: true, reasons: [], passed: "a" },
      { number: 413, close: false, reasons: ["open"] },
    ];
    const save = (name: string, value: object) =>
      writeFileSync(join(dir, name), JSON.stringify(value));
    save("finds-1.json", { finds: [FIXED], digests: [DIGEST] });
    save("closing-1.json", { decisions });
    save("finds-2.json", { finds: [other], digests: [{ ...DIGEST, number: 90 }] });
    save("closing-2.json", { decisions: [{ number: 90, close: true, reasons: [], passed: "b" }] });
    expect(readClosings(dir)).toEqual([
      { find: other, digest: { ...DIGEST, number: 90 }, passed: "b" },
      { find: FIXED, digest: DIGEST, passed: "a" },
    ]);
  });
});

/**
 * Formal verification, bounded check. The rule, from INF-20606's goal and the page: GitHub writes to
 * an issue only while main's setting is on, fewer than two of any 20 closes in a row proved wrong,
 * and the facts read just before the write still let that same reply close it; otherwise it writes
 * nothing at all. Every combination below of those facts runs through the real posting code.
 */
describe("Rule: GitHub writes only while main allows it, its closes hold and the issue may still close", () => {
  it("holds over every setting, earlier closes, find, kind of issue and change since it was decided", async () => {
    const changes: [string, (issue: Issue) => void][] = [
      ["nothing", () => {}],
      [
        "a stranger wrote",
        (issue) =>
          void issue.comments.push({
            login: "someone",
            type: "User",
            body: "Still there",
            at: FILED + 1.5 * HOUR,
          }),
      ],
      ["it was closed", (issue) => Object.assign(issue, { state: "closed" })],
      ["it waits on its author", (issue) => void issue.labels.add(WAITING)],
      ["GitHub closed it before", (issue) => void issue.labels.add(CLOSED_AS_SETTLED)],
      [
        "a pull request names it",
        (issue) =>
          Object.assign(issue, {
            mentions: [
              { number: 900, state: "open", pull: true, repo: "infinitary-labs/infinitary-apps" },
            ],
          }),
      ],
    ];
    let cases = 0;
    let closed = 0;
    for (const on of [true, false])
      for (const before of [[], WRONG.slice(1), WRONG])
        for (const find of [FIXED, REPEATED])
          for (const isNew of [true, false])
            for (const late of [true, false])
              for (const older of ["open", "closed"])
                for (const sameReply of [true, false])
                  for (const [change, apply] of changes) {
                    const issue = isNew ? untouched([NEEDS_TRIAGE, "bug"]) : welcomed();
                    const { passed } = await decided(find, setUp(issue).gh);
                    apply(issue);
                    const api = setUp(issue, { older, before });
                    await closeWith(api, [{ find, passed: sameReply ? passed : "another" }], {
                      now: late ? postsUntil(iso(FILED)) : FILED + 2 * HOUR,
                      mainCloses: async () => on,
                    });
                    const may =
                      on &&
                      before.length < 2 &&
                      change === "nothing" &&
                      sameReply &&
                      !(isNew && late) &&
                      (find === FIXED || older === "open");
                    const what = JSON.stringify({
                      on,
                      before,
                      find: find.found,
                      isNew,
                      late,
                      older,
                      sameReply,
                      change,
                    });
                    expect(api.writes.length > 0, what).toBe(may);
                    if (may) expect(issue.state, what).toBe("closed");
                    cases++;
                    closed += Number(may);
                  }
    expect(cases).toBe(2 * 3 * 2 * 2 * 2 * 2 * 2 * 6);
    expect(closed).toBeGreaterThan(0);
  });

  it("reads the setting from main, and a version with it off closes none", async () => {
    const main = (text: string) => ({
      read: async () => ({ content: Buffer.from(text).toString("base64") }),
    });
    const on = "export const GITHUB_CLOSES = true;\n";
    expect(await closesOnMain(main(on) as never, true)).toBe(true);
    expect(await closesOnMain(main(on.replace("true", "false")) as never, true)).toBe(false);
    expect(await closesOnMain(main(on) as never, false)).toBe(false);
  });
});

describe("the closes that stop GitHub's closing", () => {
  const rows = (count: number, wrong: readonly number[]) => {
    const items = Array.from({ length: count }, (_, i) => ({
      number: 1000 - i,
      // Every other wrong one closed again since, for another reason and much later.
      state: wrong.includes(i) && i % 2 === 0 ? "open" : "closed",
      closed_at: wrong.includes(i)
        ? i % 2
          ? iso(FILED + 900 * HOUR)
          : null
        : iso(FILED + i * HOUR),
      labels: wrong.includes(i) && i % 2 ? AGAIN : [{ name: CLOSED_AS_SETTLED }],
    }));
    return { items, times: Object.fromEntries(wrong.map((i) => [1000 - i, FILED + i * HOUR])) };
  };

  // Bounded check: every place of up to three wrong closes among up to 45 in a row.
  it("are two that proved wrong within any 20 in a row, open still or closed again, over every place of up to three", () => {
    expect([IN_A_ROW, MOST_WRONG]).toEqual([20, 2]);
    for (const count of [1, 2, 19, 20, 21, 22, 45])
      for (let a = 0; a < count; a++)
        for (let b = a; b < count; b++)
          for (let c = b; c < count; c++) {
            const wrong = [...new Set([a, b, c])];
            const { items, times } = rows(count, wrong);
            const near = wrong.filter((i) => wrong.some((j) => i !== j && Math.abs(i - j) < 20));
            expect(wrongCloses(items, times), JSON.stringify({ count, wrong })).toEqual(
              near.map((i) => 1000 - i).sort((x, y) => x - y),
            );
          }
  });

  it("count one whose time GitHub does not say beside every other", async () => {
    const { items } = rows(45, [0, 44]);
    expect(wrongCloses(items, { 1000: FILED })).toEqual([956, 1000]);
    const gh = { readAll: async (path: string) => (path.includes("/events") ? [] : items) };
    expect(await readWrongCloses(gh as never)).toEqual([956, 1000]);
  });

  it("are named in every list, and the day's first names one in ten of yesterday's closes to read again", () => {
    // 2026-12-20, 10:00 UTC is 2 AM on that day in the Pacific zone.
    const now = FILED + 24 * HOUR;
    const close = (number: number, hours: number) => ({
      number,
      state: "closed",
      closed_at: iso(FILED + hours * HOUR),
    });
    const settled = [
      close(410, 0),
      close(411, 0),
      close(420, -3),
      close(430, 21),
      close(440, 23),
      { number: 450, state: "open", closed_at: null },
      { ...close(470, 1), labels: AGAIN },
    ];
    expect(closesToRecheck(settled, now)).toEqual([410, 430]);
    const labeled = [{ event: "labeled", label_name: CLOSED_AS_SETTLED, created_at: iso(FILED) }];
    const one = {
      settled,
      settledEvents: {
        450: labeled,
        470: [{ ...labeled[0]!, created_at: iso(FILED - 900 * HOUR) }],
      },
    };
    expect(settledLines(one, { now, firstToday: false })).toEqual([]);
    expect(settledLines(one, { now, firstToday: true })).toEqual([
      "For the first mate: recheck #410, #430",
    ]);
    const two = { settled, settledEvents: { 450: labeled, 470: labeled } };
    expect(settledLines(two, { now, firstToday: false })).toEqual([
      "GitHub stopped closing issues, since these closes proved wrong: #450, #470.",
    ]);
  });
});
