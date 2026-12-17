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
    const mask = i < 12 ? 1 << i : next() & 4095;
    current =
      mask & 1
        ? undefined
        : {
            ...original,
            availability: mask & 2 ? "unavailable" : original.availability,
            cardId: mask & 4 ? `card-${suffix}` : original.cardId,
            lifecycleId: mask & 8 ? `lifecycle-${suffix}` : original.lifecycleId,
            offerId: mask & 16 ? `offer-${suffix}` : original.offerId,
            task: { ...original.task, id: mask & 32 ? `task-${suffix}` : original.task.id },
            file: {
              ...original.file,
              name: mask & 64 ? `report-${suffix}.pdf` : original.file.name,
              bytes: mask & 128 ? original.file.bytes + 1 + (next() % 1024) : original.file.bytes,
              id: mask & 256 ? `file-${suffix}` : original.file.id,
              sha256: mask & 512 ? suffix : original.file.sha256,
              path: mask & 1024 ? `${path}.${suffix}` : original.file.path,
              computer: mask & 2048 ? `device-${suffix}` : original.file.computer,
            },
          };
    if (mask === 0) {
      expect((await index.resolve(offered.id))?.file.id, `unchanged offer ${i}`).toBe(
        original.file.id,
      );
    } else {
      expect(await index.resolve(offered.id), `changed offer ${i}`).toBeUndefined();
    }
    expect(await index.resolve(`unknown-${suffix}`), `unknown request ${i}`).toBeUndefined();
  }
});
