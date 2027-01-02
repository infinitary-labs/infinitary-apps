/**
 * Who tries an outside bug (docs/outside-intake.md, "Who tries a bug"). The intent is the
 * maintainer's choice of January 1, 2027, "GitHub first": a bug GitHub's machines are trying gets no
 * reproduce step of the crew's, and each bug they cannot take, did not reproduce or never got to
 * does, after a stated time at most. Every order of these events is
 * tests/intake-github-first.bounded.test.ts.
 */

import { describe, expect, it } from "vitest";
import {
  crewNews,
  type HandoffIndexItem,
  owedItems,
  quietItems,
  triesOf,
} from "../scripts/intake/owed-items.mjs";
import { hasNews } from "../scripts/intake/reproduce/lab.mjs";
import { BUGS_PER_DAY, pick } from "../scripts/intake/reproduce/list.mjs";
import type { LabEntry } from "../scripts/intake/reproduce/settle.mjs";
import { triesLine } from "../scripts/intake/sending.mjs";
import { checkDigest } from "../scripts/intake/shadow/digest.mjs";
import { handoffFiles, labelTimes } from "../scripts/intake/shadow/handoff.mjs";
import { crew, item, PERMISSIONS } from "./helpers/savedReads";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-28T18:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
/** When the bug got its label. */
const LABELED = NOW - HOUR;
const ACT = iso(NOW - 2 * HOUR);
const TAGS = ["v0.8.21"];
const DIGEST = {
  actAt: ACT,
  version: "0.8.21",
  platform: "mac",
  steps: ["Open Settings"],
  seen: "It closes.",
  expected: "It opens.",
  errors: [],
};

/** One hand-off of bug 7, made `hours` after its label; `index` is its index as the next one reads it. */
function handOff(
  hours: number,
  extra: {
    digest?: object;
    off?: "paused" | "idle" | null;
    ended?: LabEntry["status"];
    before?: HandoffIndexItem[];
  } = {},
) {
  const now = LABELED + hours * HOUR;
  const entry = {
    number: 7,
    actAt: ACT,
    version: "v0.8.21",
    runner: "macos-15",
    run: 1,
    startedAt: ACT,
    endedAt: iso(now),
    status: extra.ended!,
  };
  const entries: LabEntry[] = extra.ended ? [entry] : [];
  const index = handoffFiles(
    [
      {
        number: 7,
        createdAt: ACT,
        labels: ["needs reproduce"],
        allLabels: ["bug", "needs reproduce"],
        comments: 1,
      },
    ],
    new Map([[7, { actAt: ACT, digest: { number: 7, ...DIGEST, ...extra.digest } }]]),
    new Map([[7, null]]),
    new Map(),
    { off: extra.off ?? null, entries, now },
    { tags: TAGS, items: extra.before, labeledAt: new Map([[7, iso(LABELED)]]), now },
  )["index.json"];
  return { index, entries, now };
}

/** What a round an hour after the hand-off finds of the bug, which has the crew's first reply. */
function roundAfter({ index, now }: ReturnType<typeof handOff>, later = HOUR) {
  const open = [item(7, ACT, { labels: ["bug", "needs reproduce"], comments: 1 })];
  const tries = triesOf({ open, handoff: { index: index.items }, handedAt: iso(now) }, now + later);
  const listed = owedItems({
    open,
    comments: [crew(7, iso(LABELED + 60_000))],
    permissions: PERMISSIONS,
    local: { now: now + later, sends: true, waiting: [], tries },
  });
  return { tries: tries.get(7)!, listed: listed.batches.flat(), skipped: listed.skipped };
}

describe("a bug GitHub's machines are trying", () => {
  it("is off the list and its step is not the crew's, until 12 hours after its label", () => {
    const first = handOff(0.5);
    expect(roundAfter(first)).toMatchObject({
      tries: { by: "github", startBy: iso(LABELED + 8 * HOUR), crewFrom: iso(LABELED + 12 * HOUR) },
      listed: [],
      skipped: { trying: 1 },
    });
    expect(roundAfter(first, 11.4 * HOUR).listed).toEqual([]);
    expect(roundAfter(first, 11.5 * HOUR)).toMatchObject({
      tries: { by: "crew", why: "late" },
      listed: [7],
    });
  });

  it("stays GitHub's for 12 hours after the newest hand-off where that says nothing of it", () => {
    const open = [item(7, iso(NOW), { labels: ["bug", "needs reproduce"] })];
    const who = (now: number) =>
      triesOf({ open, handoff: { index: [] }, handedAt: iso(NOW - HOUR) }, now).get(7)!.by;
    expect(who(NOW + 11.9 * HOUR)).toBe("github");
    expect(who(NOW + 12 * HOUR)).toBe("crew");
  });

  it("is still listed for the first reply it lacks", () => {
    const { index, now } = handOff(0.5);
    const open = [item(7, ACT, { labels: ["bug", "needs reproduce"] })];
    const tries = triesOf({ open, handoff: { index: index.items }, handedAt: iso(now) }, now);
    expect(owedItems({ open, local: { now, sends: true, tries } }).batches).toEqual([[7]]);
  });
});

describe("a bug the crew tries", () => {
  it.each([
    ["it has only a phone to run on", { digest: { platform: "phone" } }, "noMachine"],
    ["it names no version", { digest: { version: null } }, "noVersion"],
    ["its version has no release tag", { digest: { version: "9.9.9" } }, "noVersion"],
    ["it has no steps", { digest: { steps: [] } }, "noDigest"],
    ["the lab is paused", { off: "paused" as const }, "off"],
    ["the lab is off", { off: "idle" as const }, "off"],
  ])("is the crew's from its first hand-off when %s", (_, extra, why) => {
    expect(roundAfter(handOff(0.5, extra))).toMatchObject({
      tries: { by: "crew", why },
      listed: [7],
    });
  });

  it.each(["not-reproduced", "unconfirmed", "flagged", "stopped", "limited", "failed"] as const)(
    "is the crew's once GitHub's try ended %s, which starts a hand-off",
    (ended) => {
      const before = handOff(0.5).index;
      const after = handOff(3, { ended, before: before.items });
      expect(hasNews({ index: before, entries: after.entries, off: null, now: after.now })).toBe(
        true,
      );
      expect(roundAfter(after)).toMatchObject({ tries: { by: "crew", why: ended }, listed: [7] });
    },
  );

  it("is nobody's once GitHub reproduced it, even where the crew had it", () => {
    const crews = handOff(0.5, { off: "paused" }).index.items;
    expect(roundAfter(handOff(3, { ended: "reproduced", before: crews })).tries).toEqual({
      by: "nobody",
    });
  });

  it("is the crew's 4 hours after a hand-off that says the lab went off, and stays so once it is on", () => {
    const first = handOff(0.5).index.items;
    const off = handOff(2, { off: "paused", before: first });
    expect(roundAfter(off, 3.9 * HOUR).tries.by).toBe("github");
    expect(roundAfter(off, 4 * HOUR)).toMatchObject({ tries: { by: "crew" }, listed: [7] });
    const late = handOff(6, { before: off.index.items });
    expect(late.index.items[0]!.tries).toMatchObject({ by: "crew", why: "late" });
  });

  it("is the crew's after 12 hours when it found no place within the day's limit, and no run starts it then", () => {
    const { index, now } = handOff(0.5);
    const today = Array.from({ length: BUGS_PER_DAY }, (_, i) => ({
      number: 100 + i,
      actAt: ACT,
      tag: "v0.8.21",
      runner: "macos-15",
      run: 1,
      startedAt: iso(now),
    }));
    const start = (at: number, ledger: typeof today) =>
      pick({
        items: index.items as Parameters<typeof pick>[0]["items"],
        digests: new Map([[7, DIGEST]]),
        tags: TAGS,
        ledger,
        now: at,
        run: 1,
      });
    expect(start(now, today)).toMatchObject({ picked: [], skipped: { later: 1 } });
    expect(start(LABELED + 7.9 * HOUR, []).picked.map((bug) => bug.number)).toEqual([7]);
    expect(start(LABELED + 8 * HOUR, [])).toMatchObject({ picked: [], skipped: { notGitHubs: 1 } });
    expect(hasNews({ index, entries: [], off: null, now: LABELED + 11.9 * HOUR })).toBe(false);
    expect(hasNews({ index, entries: [], off: null, now: LABELED + 12 * HOUR })).toBe(true);
    expect(handOff(12, { before: index.items }).index.items[0]!.tries).toMatchObject({
      by: "crew",
      why: "late",
    });
  });

  it("ends what a round said it owed the bug", () => {
    const now = LABELED + 3 * HOUR;
    const quiet = [{ number: 7, holder: null, review: false, since: LABELED + 2 * HOUR }];
    const open = [item(7, ACT, { labels: ["bug", "needs reproduce"] })];
    const resting = (handed: ReturnType<typeof handOff>) =>
      quietItems({
        open,
        quiet,
        news: crewNews(
          triesOf({ open, handoff: { index: handed.index.items }, handedAt: iso(now) }, now),
        ),
      }).map((entry) => entry.number);
    expect(resting(handOff(0.5))).toEqual([7]);
    expect(resting(handOff(3, { ended: "not-reproduced" }))).toEqual([]);
  });
});

/**
 * The maintainer's second choice of that day: GitHub's Macs only for a bug that involves the Mac
 * itself, and a Mac for the crew's own step when Linux may have missed a fault only a Mac shows.
 */
describe("the system a bug is tried on", () => {
  const LINUX = "ubuntu-24.04";
  const MAC = "macos-15";
  const WINDOWS = "windows-2025";
  /** What the report names, whether its reader found it involves the Mac itself, GitHub's machine and the crew's. */
  it.each<[string | null, boolean | undefined, string | null, "a Mac" | "any"]>([
    ["mac", true, MAC, "a Mac"],
    ["mac", false, LINUX, "a Mac"],
    // Read before readers said so.
    ["mac", undefined, MAC, "a Mac"],
    [null, true, MAC, "a Mac"],
    [null, false, LINUX, "a Mac"],
    [null, undefined, LINUX, "a Mac"],
    ["windows", true, WINDOWS, "any"],
    ["windows", false, WINDOWS, "any"],
    ["windows", undefined, WINDOWS, "any"],
    ["linux", true, LINUX, "any"],
    ["linux", false, LINUX, "any"],
    ["linux", undefined, LINUX, "any"],
    ["phone", true, null, "any"],
    ["phone", false, null, "any"],
    ["phone", undefined, null, "any"],
  ])(
    "for a report that names %s and involves the Mac itself %s is %s on GitHub, and the crew's step takes %s",
    (platform, needsMac, runner, step) => {
      const digest = { ...DIGEST, platform, needsMac };
      const first = handOff(0.5, { digest });
      const { picked } = pick({
        items: first.index.items as Parameters<typeof pick>[0]["items"],
        digests: new Map([[7, digest]]),
        tags: TAGS,
        now: first.now,
        run: 1,
      });
      expect(picked.map((bug) => bug.runner)).toEqual(runner ? [runner] : []);
      // Once GitHub's try missed it, or its time passed with no word of one.
      const missed = handOff(3, { digest, ended: "not-reproduced", before: first.index.items });
      for (const round of [roundAfter(missed), roundAfter(first, 12 * HOUR)]) {
        expect(round).toMatchObject({ tries: { by: "crew" }, listed: [7] });
        expect(triesLine(7, round.tries).startsWith("#7: the crew tries it on a Mac, since ")).toBe(
          step === "a Mac",
        );
      }
    },
  );

  it("comes from the reader's own answer, which an older digest lacks", () => {
    const read = (part: object) =>
      checkDigest(
        {
          items: [
            {
              number: 7,
              kind: "issue",
              author: "reporter-7",
              authorCanWrite: false,
              reading: "bug",
              ...DIGEST,
              ...part,
            },
          ],
        },
        [7],
      );
    expect(read({ needsMac: false }).items[0]).toMatchObject({ platform: "mac", needsMac: false });
    expect(read({ needsMac: true }).items[0]).toMatchObject({ needsMac: true });
    expect(read({ needsMac: null }).items[0]).not.toHaveProperty("needsMac");
    expect(read({ needsMac: "no" }).unread).toEqual([
      { number: 7, reason: "needsMac is not true or false" },
    ]);
  });
});

describe("when a bug got its label", () => {
  it("is read once for each new one, and counts from its filing where GitHub will not say", async () => {
    const asked: string[] = [];
    const put = (name: string, at: string) => ({
      event: "labeled",
      label: { name },
      created_at: at,
    });
    const gh = {
      readAll: async (path: string) => {
        asked.push(path);
        if (path.includes("/issues/3/")) throw new Error("GitHub answered 502");
        return [
          put("needs reproduce", ACT),
          { event: "unlabeled", label: { name: "needs reproduce" }, created_at: ACT },
          put("needs reproduce", iso(LABELED)),
          put("bug", iso(NOW)),
        ];
      },
    };
    const bug = (number: number, label = "needs reproduce") => ({
      number,
      createdAt: ACT,
      labels: [label],
      allLabels: [label],
      comments: 0,
    });
    const labeled = [bug(1), bug(2), bug(3), bug(4, "needs maintainer")];
    const told = [{ number: 2, tries: { by: "nobody" as const } }];
    const times = await labelTimes(gh, labeled, told);
    expect([...times]).toEqual([[1, iso(LABELED)]]);
    expect(asked).toHaveLength(2);
    const { items } = handoffFiles(
      labeled,
      new Map([[3, { actAt: ACT, digest: { number: 3, ...DIGEST } }]]),
      new Map(),
      new Map(),
      null,
      { tags: TAGS, items: told, labeledAt: times, now: NOW },
    )["index.json"];
    expect(items[2]!.tries).toMatchObject({ crewFrom: iso(Date.parse(ACT) + 12 * HOUR) });
    expect(items[3]).not.toHaveProperty("tries");
  });
});
