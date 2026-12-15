import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { cardFileId } from "@shared/cardFiles";
import { expect, it } from "vitest";
import { type OfferedTaskAttachment, TaskAttachments } from "./taskAttachments";

// The approved panel action may open only the attachment version still offered.
it("rejects generated requests when the offered attachment no longer matches", async () => {
  const path = "tests/fixtures/pdf/boiler-service-report.pdf";
  const bytes = await readFile(path);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const original: OfferedTaskAttachment = {
    cardId: "report-card",
    lifecycleId: "report-lifecycle",
    offerId: "report-offer",
    file: {
      id: cardFileId("report-task", sha256),
      name: "report.pdf",
      bytes: bytes.length,
      sha256,
      path,
    },
    task: { id: "report-task", key: "REPORT-1", title: "Prepare the service report" },
    at: 1,
    availability: "available",
  };
  let seed = 0x72e91;
  const next = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return seed >>> 0;
  };
  let current: OfferedTaskAttachment | undefined = original;
  let serial = 0;
  const index = new TaskAttachments(
    async () => current,
    () => `attachment-${++serial}`,
  );

  for (let i = 0; i < 512; i++) {
    current = original;
    const [offered] = index.feed([original]);
    if (!offered) throw new Error("The report was not offered");
    expect((await index.resolve(offered.id))?.file.id, `current offer ${i}`).toBe(original.file.id);
    const suffix = next().toString(16);
    switch (next() % 12) {
      case 0:
        current = undefined;
        break;
      case 1:
        current = { ...original, availability: "unavailable" };
        break;
      case 2:
        current = { ...original, cardId: `card-${suffix}` };
        break;
      case 3:
        current = { ...original, lifecycleId: `lifecycle-${suffix}` };
        break;
      case 4:
        current = { ...original, offerId: `offer-${suffix}` };
        break;
      case 5:
        current = { ...original, task: { ...original.task, id: `task-${suffix}` } };
        break;
      case 6:
        current = { ...original, file: { ...original.file, name: `report-${suffix}.pdf` } };
        break;
      case 7:
        current = { ...original, file: { ...original.file, bytes: original.file.bytes + 1 } };
        break;
      case 8:
        current = { ...original, file: { ...original.file, id: `file-${suffix}` } };
        break;
      case 9:
        current = { ...original, file: { ...original.file, sha256: suffix } };
        break;
      case 10:
        current = { ...original, file: { ...original.file, path: `${path}.${suffix}` } };
        break;
      case 11:
        current = { ...original, file: { ...original.file, computer: `device-${suffix}` } };
        break;
    }
    expect(await index.resolve(offered.id), `changed offer ${i}`).toBeUndefined();
    expect(await index.resolve(`unknown-${suffix}`), `unknown request ${i}`).toBeUndefined();
  }
});
