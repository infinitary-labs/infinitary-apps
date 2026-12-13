import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, readFile, rm, stat, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cardFileId } from "@shared/cardFiles";
import { PDF_VIEW_MAX_BYTES } from "@shared/viewableFiles";
import { expect, it } from "vitest";
import { setup } from "../../../tests/helpers/cardServiceHarness";
import { seedTask } from "../tasks/seedTask";
import { TaskAttachmentOffers } from "./taskAttachmentOffers";
import { safeTaskAttachmentLabel, TaskAttachments } from "./taskAttachments";

// The feed's safe label must fit its published 160-unit contract without splitting a character.
it("fits long filenames with astral characters into the label contract", () => {
  const label = safeTaskAttachmentLabel(`${"📄".repeat(39)}${"a".repeat(83)}.pdf`);
  expect(label).toBe(`${"📄".repeat(39)}${"a".repeat(82)}`);
  expect(label.length).toBe(160);
  expect(safeTaskAttachmentLabel(`${"a".repeat(159)}📄.pdf`)).toBe("a".repeat(159));
});

// The captain asked for a bounded feed, newest first, of offered task attachments.
it("returns the newest 50 offered reports without their private file data", async () => {
  let now = 1000;
  const { tasks, cardStore, make } = setup(undefined, () => now);
  const cards = make();
  try {
    for (let number = 0; number < 51; number++) {
      const path =
        number === 49
          ? "tests/fixtures/forge/measurement.zip"
          : "tests/fixtures/pdf/boiler-service-report.pdf";
      const data = await readFile(path);
      const sha256 = createHash("sha256").update(data).digest("hex");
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
              name: number === 49 ? "measurement.zip" : `Report ${number}.pdf`,
              kind: number === 50 ? "pdf" : number === 49 ? "other" : undefined,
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
      Array.from({ length: 50 }, (_, index) =>
        index === 1 ? "measurement.zip" : `Report ${50 - index}.pdf`,
      ),
    );
    expect(feed.slice(0, 3).map((item) => item.viewability)).toEqual([
      "viewable",
      "unsupported",
      "unknown",
    ]);
    expect(new Set(feed.map((item) => item.id)).size).toBe(50);
    expect(JSON.stringify(feed)).not.toContain("tests/fixtures/");
    expect(JSON.stringify(feed)).not.toContain(
      createHash("sha256")
        .update(await readFile("tests/fixtures/pdf/boiler-service-report.pdf"))
        .digest("hex"),
    );
  } finally {
    cards.dispose();
  }
});

// The approved attachment feed must report files the viewer cannot show honestly.
it("reports a PDF beyond the viewer size limit as unsupported", async () => {
  const root = await mkdtemp(join(tmpdir(), "inf-attachment-large-"));
  const { tasks, cardStore, make } = setup();
  const cards = make();
  try {
    const path = join(root, "report.pdf");
    await writeFile(path, await readFile("tests/fixtures/pdf/boiler-service-report.pdf"));
    await truncate(path, PDF_VIEW_MAX_BYTES + 1);
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    const sha256 = hash.digest("hex");
    seedTask(tasks, { id: "large-report", title: "Large service report", status: "idle" });
    cards.emitCrewmateCard(
      "large-report",
      {
        title: "Service report",
        body: "<p>Report attached.</p>",
        actions: [],
        files: [
          {
            id: cardFileId("large-report", sha256),
            name: "report.pdf",
            bytes: PDF_VIEW_MAX_BYTES + 1,
            sha256,
            path,
            kind: "pdf",
          },
        ],
      },
      "model",
    );
    cards.closeOut({ kind: "crewmate", taskId: "large-report" }, "report");
    const offers = new TaskAttachmentOffers(
      cardStore,
      (id) => cards.shown(id),
      (id) => tasks.get(id),
      async () => "available",
    );
    const feed = new TaskAttachments((reference) => offers.lookup(reference)).feed(
      await offers.list(),
    );
    expect(feed[0]?.viewability).toBe("unsupported");
  } finally {
    cards.dispose();
    await rm(root, { recursive: true, force: true });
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
