import { existsSync } from "node:fs";
import { join } from "node:path";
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
import { consentCardId } from "./pluginInstaller";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// The approved registry plan's part "add-from-registry", through the real installer; which commit
// is kept is listedAdd.bounded.test.ts's.
describe("adding by a listing", () => {
  it("names the author's GitHub login and the listing on the card, and keeps both with the record", async () => {
    const desk = authorDesk();
    const clock = desk.commit("tokyo-clock", itemFiles("panel", "tokyo-clock", "1.0.0", "x"));
    const notes = desk.commit("standup-notes", itemFiles("runbook", "standup-notes", "2.0.0", "x"));
    const h = await listedHarness(desk.dir);
    try {
      h.list(
        listed("panel", "tokyo-clock", [["1.0.0", clock]]),
        listed("runbook", "standup-notes", [["2.0.0", notes]]),
      );
      const card = async (id: string) => {
        await h.installer.install({ source: "listed", spec: id });
        const found = h.cards().find((one) => one.id === consentCardId(id));
        h.supervisor.cardActions.act(consentCardId(id), "add");
        await h.settled();
        return found;
      };
      const panel = await card("tokyo-clock");
      // The files say Acme made it; GitHub's account is what the card names.
      expect(panel?.title).toBe("Add the Token watch panel by ana-r?");
      expect(panel?.meta).toBe("ana-r 1.0.0");
      expect(panel?.body).toContain(
        `<b>ana-r</b> <code class="inf-grants-source">${DESK}/tokyo-clock</code>`,
      );
      expect(panel?.body).toContain("Listed in Community as tokyo-clock, version 1.0.0");
      expect(panel?.body).not.toContain("will follow its guidance");
      const runbook = await card("standup-notes");
      expect(runbook?.body).toContain("Listed in Community as standup-notes, version 2.0.0");
      expect(runbook?.body).toContain("Your first mate and crew will follow its guidance.");
      expect(h.records.installed()).toMatchObject([
        {
          id: "standup-notes",
          kind: "runbook",
          spec: `${DESK}#${notes}`,
          listing: {
            id: "standup-notes",
            version: "2.0.0",
            author: "ana-r",
            folder: "standup-notes",
          },
        },
        {
          id: "tokyo-clock",
          kind: "panel",
          spec: `${DESK}#${clock}`,
          listing: { id: "tokyo-clock", version: "1.0.0", author: "ana-r", folder: "tokyo-clock" },
        },
      ]);
    } finally {
      h.personal.dispose();
    }
  });

  it("is judged by an organization's sources as the GitHub repository it names, before anything is fetched", async () => {
    let policy: ManagedPolicy = UNMANAGED;
    const desk = authorDesk();
    const commit = desk.commit("tokyo-clock", itemFiles("panel", "tokyo-clock", "1.0.0", "x"));
    const h = await listedHarness(desk.dir, { policy: () => policy });
    try {
      h.list(listed("panel", "tokyo-clock", [["1.0.0", commit]]));
      // The list itself lives under infinitary-labs, which allows nothing it lists.
      policy = installSources(["git:github.com/infinitary-labs"]);
      const ask = () => h.installer.install({ source: "listed", spec: "tokyo-clock" });
      expect(await ask()).toContain("allows adding runbooks and panels only from");
      expect(h.state.fetched).toEqual([]);
      policy = installSources(["git:github.com/ana-r"]);
      expect(await ask()).toContain("The captain is asked on a card");
    } finally {
      h.personal.dispose();
    }
  });

  it.each([
    [
      "another id",
      { id: "world-clock", folder: "tokyo-clock" },
      "1.0.0",
      'the panel "tokyo-clock"',
    ],
    ["another kind", { kind: "runbook" }, "1.0.0", 'not the runbook "tokyo-clock"'],
    ["another version", {}, "3.0.0", "3.0.0 its listing names"],
  ] as const)("refuses files that are %s than listed", async (_, change, version, why) => {
    const desk = authorDesk();
    const commit = desk.commit("tokyo-clock", itemFiles("panel", "tokyo-clock", "1.0.0", "x"));
    const h = await listedHarness(desk.dir);
    try {
      const listing = listed("panel", "tokyo-clock", [[version, commit]], change);
      h.list(listing);
      expect(await h.installer.install({ source: "listed", spec: listing.id })).toContain(why);
      expect(h.cards()).toEqual([]);
      expect(existsSync(join(h.paths.pluginsStagingDir, "tokyo-clock"))).toBe(false);
    } finally {
      h.personal.dispose();
    }
  });

  it("says in plain words what the list says, or that it could not be read", async () => {
    const desk = authorDesk();
    const commit = desk.commit("tokyo-clock", itemFiles("panel", "tokyo-clock", "1.0.0", "x"));
    const h = await listedHarness(desk.dir);
    const ask = (spec: string) => h.installer.install({ source: "listed", spec });
    try {
      h.state.index = null;
      expect(await ask("tokyo-clock")).toContain("could not be read");
      h.state.index = { version: 2 };
      expect(await ask("tokyo-clock")).toContain("An update to Infinitary may");
      h.list(
        listed("panel", "tokyo-clock", [["1.0.0", commit]], { withdrawn: { reason: "gone" } }),
      );
      expect(await ask("tokyo-clock")).toContain("was withdrawn from the list");
      expect(await ask(`tokyo-clock#${commit}`)).toContain("Name a listing by its id alone");
      // A reading past its day may miss a withdrawal, so it adds nothing.
      h.list(listed("panel", "tokyo-clock", [["1.0.0", commit]]));
      expect(await ask("tokyo-clock")).toContain("The captain is asked on a card");
      h.state.index = null;
      h.state.now += 24 * 60 * 60 * 1000;
      expect(await ask("tokyo-clock")).toContain("could not be read");
    } finally {
      h.personal.dispose();
    }
  });

  it("saves the listing of a panel first added by its address", async () => {
    const desk = authorDesk();
    const commit = desk.commit("tokyo-clock", itemFiles("panel", "tokyo-clock", "1.0.0", "x"));
    const h = await listedHarness(desk.dir);
    try {
      h.state.answers = (at) => at;
      h.list(listed("panel", "tokyo-clock", [["1.0.0", commit]]));
      await h.installer.install({ source: "listed", spec: "tokyo-clock" });
      h.supervisor.cardActions.act(consentCardId("tokyo-clock"), "add");
      await h.settled();
      h.db.prepare("UPDATE plugins SET listing_json = NULL").run();
      expect(h.records.get("tokyo-clock")?.listing).toBeNull();
      const again = () => h.installer.install({ source: "listed", spec: "tokyo-clock" });
      expect(await again()).toContain("asks for nothing new");
      expect(h.records.get("tokyo-clock")?.listing?.version).toBe("1.0.0");
      expect(await again()).toContain("nothing changed");
    } finally {
      h.personal.dispose();
    }
  });
});
