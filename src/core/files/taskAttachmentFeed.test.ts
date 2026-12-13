import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { cardFileId } from "@shared/cardFiles";
import { expect, it } from "vitest";
import { setup } from "../../../tests/helpers/cardServiceHarness";
import { seedTask } from "../tasks/seedTask";
import { TaskAttachmentOffers } from "./taskAttachmentOffers";
import { TaskAttachments } from "./taskAttachments";

// The captain asked for a bounded feed, newest first, of offered task attachments.
it("returns the newest 50 offered reports without their private file data", async () => {
  let now = 1000;
  const { tasks, cardStore, make } = setup(undefined, () => now);
  const cards = make();
  try {
    const path = "tests/fixtures/pdf/boiler-service-report.pdf";
    const data = await readFile(path);
    const sha256 = createHash("sha256").update(data).digest("hex");
    for (let number = 0; number < 51; number++) {
      now = 1000 + number;
      const taskId = `report-${number}`;
      seedTask(tasks, { id: taskId, title: `Service report ${number}`, status: "idle" });
      cards.emitCrewmateCard(
        taskId,
        {
          title: "Service report",
          body: "<p>The report is attached.</p>",
          actions: [],
          files: [
            {
              id: cardFileId(taskId, sha256),
              name: `Report ${number}.pdf`,
              bytes: data.length,
              sha256,
              path,
            },
          ],
        },
        "model",
      );
      cards.closeOut({ kind: "crewmate", taskId }, "report");
    }
    const offers = new TaskAttachmentOffers(
      cardStore,
      (id) => cards.shown(id),
      (id) => tasks.get(id),
      async (file) => ((await stat(file.path)).isFile() ? "available" : "unavailable"),
    );
    const index = new TaskAttachments((reference) => offers.lookup(reference));
    const feed = index.feed(await offers.list());
    expect(feed.map((item) => item.label)).toEqual(
      Array.from({ length: 50 }, (_, index) => `Report ${50 - index}.pdf`),
    );
    expect(new Set(feed.map((item) => item.id)).size).toBe(50);
    expect(JSON.stringify(feed)).not.toContain(path);
    expect(JSON.stringify(feed)).not.toContain(sha256);
  } finally {
    cards.dispose();
  }
});

// The bounded feed keeps newest eligible attachments when an offered name has no safe label.
it("fills the feed past an unusable attachment label", async () => {
  let now = 1000;
  const { tasks, cardStore, make } = setup(undefined, () => now);
  const cards = make();
  try {
    const path = "tests/fixtures/pdf/boiler-service-report.pdf";
    const data = await readFile(path);
    const sha256 = createHash("sha256").update(data).digest("hex");
    for (let number = 0; number < 51; number++) {
      now = 1000 + number;
      const taskId = `report-${number}`;
      seedTask(tasks, { id: taskId, title: `Service report ${number}`, status: "idle" });
      cards.emitCrewmateCard(
        taskId,
        {
          title: "Service report",
          body: "<p>The report is attached.</p>",
          actions: [],
          files: [
            {
              id: cardFileId(taskId, sha256),
              name: number === 50 ? "\u202e" : `Report ${number}.pdf`,
              bytes: data.length,
              sha256,
              path,
            },
          ],
        },
        "model",
      );
      cards.closeOut({ kind: "crewmate", taskId }, "report");
    }
    const offers = new TaskAttachmentOffers(
      cardStore,
      (id) => cards.shown(id),
      (id) => tasks.get(id),
      async (file) => ((await stat(file.path)).isFile() ? "available" : "unavailable"),
    );
    const index = new TaskAttachments((reference) => offers.lookup(reference));
    const feed = index.feed(await offers.list());
    expect(feed.map((item) => item.label)).toEqual(
      Array.from({ length: 50 }, (_, index) => `Report ${49 - index}.pdf`),
    );
  } finally {
    cards.dispose();
  }
});
