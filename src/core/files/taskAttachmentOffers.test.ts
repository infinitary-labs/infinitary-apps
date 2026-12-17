import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type CardFile, cardFileId } from "@shared/cardFiles";
import { expect, it } from "vitest";
import { setup } from "../../../tests/helpers/cardServiceHarness";
import { seedTask } from "../tasks/seedTask";
import { TaskAttachmentOffers } from "./taskAttachmentOffers";
import { TaskAttachments } from "./taskAttachments";

// The captain asked for only the attachment version actually offered to them.
it("keeps a held revision out of the feed and invalidates the old offer when it is replaced", async () => {
  const root = await mkdtemp(join(tmpdir(), "inf-attachment-offers-"));
  const { tasks, cardStore, make } = setup();
  seedTask(tasks, { id: "t1", title: "Prepare the service report", status: "idle" });
  const cards = make();
  try {
    const file = async (fixture: string, name: string): Promise<CardFile> => {
      const bytes = await readFile(fixture);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const path = join(root, name);
      await writeFile(path, bytes);
      return { id: cardFileId("t1", sha256), name, bytes: bytes.length, sha256, path };
    };
    const first = await file("tests/fixtures/pdf/boiler-service-report.pdf", "report.pdf");
    const revised = await file("tests/fixtures/panel-files/outside/note.pdf", "note.pdf");
    const offers = new TaskAttachmentOffers(
      cardStore,
      (id) => cards.shown(id),
      (id) => tasks.get(id),
      async (item) => {
        try {
          return (await stat(item.path)).isFile() ? "available" : "unavailable";
        } catch {
          return "unavailable";
        }
      },
    );
    const index = new TaskAttachments((reference) => offers.lookup(reference));
    const id = cards.emitCrewmateCard(
      "t1",
      { title: "Service report", body: "<p>Report attached.</p>", actions: [], files: [first] },
      "model",
    );
    expect(index.feed(await offers.list())).toEqual([]);
    cards.closeOut({ kind: "crewmate", taskId: "t1" }, "report");
    const [shown] = index.feed(await offers.list());
    if (!shown) throw new Error("The offered report was missing from the feed");
    expect(shown).toMatchObject({
      label: "report.pdf",
      task: { id: "t1", title: "Prepare the service report" },
      availability: "available",
    });
    expect(JSON.stringify(shown)).not.toContain(first.path);
    expect(JSON.stringify(shown)).not.toContain(first.sha256);
    expect(shown.id).not.toBe(first.id);
    const shownOffer = cards.shown(id)?.offerId;
    if (!shownOffer) throw new Error("The report was not offered");
    cards.seen(id, shownOffer);
    cards.emitCrewmateCard(
      "t1",
      {
        id,
        title: "Revised service report",
        body: "<p>Updated report attached.</p>",
        actions: [],
        files: [revised],
      },
      "model",
    );
    expect(index.feed(await offers.list()).map((item) => item.label)).toEqual(["report.pdf"]);
    expect((await index.resolve(shown.id))?.file.id).toBe(first.id);
    cards.closeOut({ kind: "crewmate", taskId: "t1" }, "idle");
    expect(cards.shown(id)?.offerId).not.toBe(shownOffer);
    expect(await index.resolve(shown.id)).toBeUndefined();
    const [replacement] = index.feed(await offers.list());
    if (!replacement) throw new Error("The revised report was missing from the feed");
    expect(replacement.label).toBe("note.pdf");
    await rm(revised.path);
    expect(await index.resolve(replacement.id)).toBeUndefined();
    expect(index.feed(await offers.list())[0]?.availability).toBe("unavailable");
    await writeFile(revised.path, await readFile("tests/fixtures/panel-files/outside/note.pdf"));
    cards.close(id, { kind: "crewmate", taskId: "t1" });
    expect(await index.resolve(replacement.id)).toBeUndefined();
    expect(index.feed(await offers.list())).toEqual([]);
  } finally {
    cards.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
