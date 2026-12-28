import { existsSync, readdirSync } from "node:fs";
import type { ListedFound } from "@shared/listings";
import { type ManagedPolicy, UNMANAGED } from "@shared/managedPolicy";
import { describe, expect, it, vi } from "vitest";
import {
  authorDesk,
  DESK,
  itemFiles,
  listed,
  listedHarness,
} from "../../../tests/helpers/listedAdds";
import { installSources } from "../../../tests/helpers/pluginInstallerHarness";
import { communityLists } from "./communityLists";
import { consentCardId } from "./pluginInstaller";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// INF-17153's approved plan, part "community-lists": rows from the index read, "a runbook's files as
// text or a panel's reach", Add raising "the same consent card as asking the first mate", "already
// added" and "Blocked by your organization", through the real installer. Which commit a look shows is
// listedAdd.bounded.test.ts's. INF-19239's approved plan: Find answers "each with added, blocked, mine
// and update state".
async function community(
  policy: { now: ManagedPolicy } = { now: UNMANAGED },
  made: Parameters<typeof communityLists>[0]["made"] = {
    items: async () => [],
    login: () => undefined,
  },
) {
  const desk = authorDesk();
  const h = await listedHarness(desk.dir, { policy: () => policy.now });
  const lists = communityLists({
    listings: h.listings,
    installer: h.installer,
    records: h.records,
    made,
    policy: () => policy.now,
  });
  return { desk, h, lists };
}

/** How each found row stands, as Find draws it. */
const stands = ({ rows }: ListedFound) =>
  Object.fromEntries(
    rows.map(({ id, added, blocked, mine, update }) => [id, { added, blocked, mine, update }]),
  );

describe("Community's lists", () => {
  it("shows a runbook's files as text and what a panel's files reach, and keeps nothing", async () => {
    const { desk, h, lists } = await community();
    try {
      const notes = desk.commit("standup-notes", {
        ...itemFiles("runbook", "standup-notes", "1.0.0", "x"),
        "logo.png": "\u0089PNG\u0000",
        "parts/morning.md": "# Morning\n",
      });
      const clock = desk.commit("tokyo-clock", itemFiles("panel", "tokyo-clock", "1.0.0", "x"));
      h.list(
        listed("runbook", "standup-notes", [["1.0.0", notes]]),
        listed("panel", "tokyo-clock", [["1.0.0", clock]], {
          description: "Reads nothing of yours.",
        }),
      );
      const look = await lists.look("standup-notes");
      expect(look.state === "runbook" && look.files.map((file) => [file.name, file.text])).toEqual([
        ["crew.md", "End each report with a line for the notes.\n"],
        ["guide.md", "Gather yesterday.\n"],
        ["logo.png", undefined],
        ["mark.txt", "x"],
        ["parts/morning.md", "# Morning\n"],
        ["runbook.json", itemFiles("runbook", "standup-notes", "1.0.0", "x")["runbook.json"]],
      ]);
      expect(await lists.look("tokyo-clock")).toMatchObject({
        state: "panel",
        reach: { reads: ["tasks.board"], moves: false },
      });
      expect(h.cards()).toEqual([]);
      expect(h.records.get("standup-notes")).toBeUndefined();
      expect(h.records.get("tokyo-clock")).toBeUndefined();
      const staging = h.paths.pluginsStagingDir;
      expect(
        existsSync(staging) ? readdirSync(staging).filter((n) => n.startsWith(".look")) : [],
      ).toEqual([]);
    } finally {
      h.personal.dispose();
    }
  });

  it("adds through the card asking the first mate raises, and then says it is added", async () => {
    const { desk, h, lists } = await community();
    try {
      const clock = desk.commit("tokyo-clock", itemFiles("panel", "tokyo-clock", "1.0.0", "x"));
      h.list(listed("panel", "tokyo-clock", [["1.0.0", clock]]));
      const card = () => h.cards().find((one) => one.id === consentCardId("tokyo-clock"));
      const told = ({ title, meta, body, actions }: NonNullable<ReturnType<typeof card>>) => ({
        title,
        meta,
        body,
        actions,
      });
      await h.installer.install({ source: "listed", spec: "tokyo-clock" });
      const asked = card();
      h.supervisor.cardActions.act(consentCardId("tokyo-clock"), "decline");
      await h.settled();
      expect(card()).toBeUndefined();

      expect(await lists.add("tokyo-clock")).toEqual({
        state: "asking",
        cardId: "card-plugin-tokyo-clock",
      });
      const pressed = card();
      if (!asked || !pressed) throw new Error("no consent card was raised");
      expect(told(pressed)).toEqual(told(asked));
      expect((await lists.view(false)).added).toEqual([]);
      h.supervisor.cardActions.act(consentCardId("tokyo-clock"), "add");
      await h.settled();
      expect((await lists.view(false)).added).toEqual(["tokyo-clock"]);
      expect(h.records.view("tokyo-clock")?.commit).toBe(clock);
      const second = desk.commit("tokyo-clock", itemFiles("panel", "tokyo-clock", "1.1.0", "x"));
      const both: [string, string][] = [
        ["1.0.0", clock],
        ["1.1.0", second],
      ];
      expect(stands(await lists.find({ words: "" }))).toEqual({ "tokyo-clock": { added: true } });
      h.list(listed("panel", "tokyo-clock", both));
      // A key typed reads the list as it was; opening Find asks for the newest.
      expect(stands(await lists.find({ words: "" }))).toEqual({ "tokyo-clock": { added: true } });
      expect(await lists.find({ words: "", read: "newest" })).toMatchObject({
        shared: { panel: 1, runbook: 0 },
        rows: [{ version: "1.1.0", commit: second, added: true, update: "1.1.0" }],
      });
      h.list(listed("panel", "tokyo-clock", [["1.0.0", clock]]));
      await lists.view(true);
      expect(await lists.add("tokyo-clock")).toEqual({ state: "added" });

      // Another author's listing under the id is not the one added, and says the name is taken.
      h.list(
        listed("panel", "tokyo-clock", [["1.0.0", clock]], {
          repository: "https://github.com/sam-r/desk",
          repositoryId: 987_654_321,
          author: "sam-r",
        }),
      );
      expect((await lists.view(true)).added).toEqual([]);
      const other = desk.commit("tokyo-clock", itemFiles("panel", "tokyo-clock", "1.1.0", "y"));
      h.list(
        listed("panel", "tokyo-clock", [["1.1.0", other]], {
          repository: "https://github.com/sam-r/desk",
          repositoryId: 987_654_321,
          author: "sam-r",
        }),
      );
      expect(await lists.add("tokyo-clock")).toEqual({ state: "refused", why: "taken" });
    } finally {
      h.personal.dispose();
    }
  });

  it("marks what the organization blocks, and never fetches it to look or to add", async () => {
    const policy = { now: installSources(["git:github.com/sam-r"]) };
    const { desk, h, lists } = await community(policy);
    try {
      const clock = desk.commit("tokyo-clock", itemFiles("panel", "tokyo-clock", "1.0.0", "x"));
      const own = { repository: "https://github.com/sam-r/desk", author: "sam-r" };
      h.list(
        listed("panel", "tokyo-clock", [["1.0.0", clock]]),
        listed("panel", "sams-clock", [["1.0.0", clock]], own),
      );
      expect((await lists.view(true)).blocked).toEqual(["tokyo-clock"]);
      expect(stands(await lists.find({ words: "" }))).toEqual({
        "sams-clock": {},
        "tokyo-clock": { blocked: true },
      });
      expect(await lists.look("tokyo-clock")).toEqual({ state: "refused", why: "blocked" });
      expect(await lists.add("tokyo-clock")).toEqual({ state: "refused", why: "blocked" });
      expect(h.state.fetched).toEqual([]);
      policy.now = UNMANAGED;
      expect((await lists.view(false)).blocked).toEqual([]);
      expect(await lists.look("tokyo-clock")).toMatchObject({ state: "panel" });
      expect(h.state.fetched[0]?.spec).toBe(`${DESK}#${clock}`);
    } finally {
      h.personal.dispose();
    }
  });

  it("says which listings are the captain's own, by their sign-in in any letter case", async () => {
    const item = { kind: "panel" as const, name: "Clock", folder: "/panels/clock" };
    const { h, lists } = await community(undefined, {
      items: async () => [
        { ...item, id: "tokyo-clock" },
        { ...item, id: "sams-clock" },
      ],
      login: () => "Ana-R",
    });
    try {
      h.list(
        listed("panel", "tokyo-clock", [["1.0.0", "a".repeat(40)]]),
        listed("runbook", "standup-notes", [["1.0.0", "a".repeat(40)]]),
        listed("panel", "sams-clock", [["1.0.0", "a".repeat(40)]], { author: "sam-r" }),
      );
      expect(stands(await lists.find({ words: "", read: "newest" }))).toEqual({
        "sams-clock": {},
        "standup-notes": {},
        "tokyo-clock": { mine: true },
      });
    } finally {
      h.personal.dispose();
    }
  });

  it("says why nothing can be shown or added", async () => {
    const { desk, h, lists } = await community();
    try {
      const clock = desk.commit("tokyo-clock", itemFiles("panel", "tokyo-clock", "1.0.0", "x"));
      const both = async (id: string) => [await lists.look(id), await lists.add(id)];
      const why = (reason: string) => [
        { state: "refused", why: reason },
        { state: "refused", why: reason },
      ];
      h.list(
        listed("panel", "lost-clock", [["1.0.0", "0".repeat(40)]]),
        listed("panel", "bad-clock", [["1.0.0", clock]], { withdrawn: { reason: "harmful" } }),
        listed("panel", "tokyo-clock", [["2.0.0", clock]]),
      );
      expect(await both("no-such-clock")).toEqual(why("unlisted"));
      expect(await both("bad-clock")).toEqual(why("withdrawn"));
      expect(await both("lost-clock")).toEqual(why("unfetched"));
      expect(await both("tokyo-clock")).toEqual(why("unusable"));
      h.state.index = { version: 2, items: [] };
      h.state.now += 25 * 60 * 60 * 1000;
      expect(await both("tokyo-clock")).toEqual(why("unreadable"));
      h.state.index = null;
      expect(await both("tokyo-clock")).toEqual(why("out-of-reach"));
      expect(h.cards()).toEqual([]);
    } finally {
      h.personal.dispose();
    }
  });
});
