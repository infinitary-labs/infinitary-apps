// The approved plan's part "Open a sent file from any device": opened bytes equal sent bytes from every
// view, and a gone copy or a reference says so. Each case drives the real composer or supervisor.
import { createHash } from "node:crypto";
import { rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  attachmentRefSchema,
  keptFileRefSchema,
  type SentFile,
  type SentFileRead,
} from "@shared/attachments";
import { CARD_FILE_PIECE_BYTES } from "@shared/cardFiles";
import { cardNotesSchema } from "@shared/cardNotes";
import { cardActionPayloadSchema } from "@shared/cards";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../tests/helpers/crewHarness";
import { drained, setup as setupFirstmate } from "../../tests/helpers/firstmateHarness";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { pickFrom, seededRandom } from "../../tests/helpers/seededRandom";
import { initAttachmentsDir } from "./attachments";
import { prepareComposerTurn } from "./composerTurn";
import type { CrewmateSpec } from "./orchestrator/crewSession";
import { initOverflowDir } from "./overflow";
import { EMIT_CARD_TOOL } from "./pi/cardTool";
import { bindTool } from "./session/tools";
import { transcriptLines } from "./tasks/crewTranscript";
import { TaskProtocol } from "./tasks/taskProtocol";
import { TaskTimeline } from "./tasks/taskTimeline";

fakeCrewTimersEachTest();

const LOG = Array.from({ length: 60 }, (_, i) => `vite: transformed module page${i}.tsx`).join(
  "\n",
);
const PDF = Buffer.from("%PDF-1.4\nthe quarterly report\n%%EOF\n");

function prepared() {
  const home = scratchDir("sent-file-read-");
  initAttachmentsDir(join(home, "attachments"));
  initOverflowDir(join(home, "overflow"));
  return home;
}

const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

type Read = (number: number, offset: number) => Promise<SentFileRead>;

/** Every piece from the first, joined, as each app reads a file before it shows it. */
async function whole(read: Read, number: number): Promise<Buffer> {
  const pieces: Buffer[] = [];
  let offset = 0;
  for (;;) {
    const piece = await read(number, offset);
    if (piece.state !== "ready") throw new Error(`the copy answered ${piece.state}`);
    const data = Buffer.from(piece.data, "base64");
    pieces.push(data);
    offset += data.length;
    if (offset >= piece.bytes) break;
  }
  const joined = Buffer.concat(pieces);
  const first = await read(number, 0);
  expect(first).toMatchObject({ state: "ready", bytes: joined.length, sha256: sha(joined) });
  return joined;
}

function opener(file: SentFile | undefined) {
  if (!file?.open) throw new Error(`${file?.name} does not open`);
  return file.open;
}

async function message(
  attachedFiles: Parameters<typeof prepareComposerTurn>[0],
  home = prepared(),
) {
  const h = setupFirstmate();
  await h.agent.converse(prepareComposerTurn(attachedFiles));
  await drained(h.session, 1);
  const [round] = h.tasks.capture.conversation().rounds;
  if (round?.kind !== "message") throw new Error("the message drew no round");
  const files = round.files ?? [];
  const read = (file: number): Read => {
    const { owner } = opener(files[file]);
    return (number, offset) => h.tasks.capture.sentFile(owner, number, offset);
  };
  const copyOf = (number: number): string => {
    const row = h.db.prepare("SELECT images_json FROM captain_asks").get() as {
      images_json: string;
    };
    const saved = JSON.parse(row.images_json) as { kind?: string; path?: string }[];
    const path = saved.filter((entry) => entry.kind)[number - 1]?.path;
    if (!path) throw new Error("no copy was recorded");
    return path;
  };
  return { ...h, home, files, read, copyOf };
}

async function crewmateCard() {
  prepared();
  const crewmate = fakeCrewmate();
  const h = setup(crewmate);
  const { taskId } = await h.supervisor.intake.commission({
    title: "Summarize the report",
    intent: intentOf("summarize the report"),
  });
  await tick();
  const emitCard = bindTool(EMIT_CARD_TOOL, h.specs.at(-1) as CrewmateSpec);
  await emitCard.run({
    title: "Which report should be summarized",
    body: "<p>Attach it and I will read it.</p>",
    actions: [
      { id: "read", label: "Read it", follows: "Its author takes it from here.", default: true },
      { id: "skip", label: "Skip it", follows: "Its author takes it from here." },
    ],
  });
  crewmate.emit({ type: "turn_end", taskId });
  crewmate.finishPrompt();
  await tick();
  const card = h.cardStore.listOpen().find((entry) => entry.taskId === taskId);
  if (!card) throw new Error("the crewmate's card did not go up");
  return { ...h, taskId, card };
}

const attachedPdf = [{ name: "report.pdf", data: PDF.toString("base64") }];

describe("a file the captain sent opens from the record that sent it", () => {
  it("opens a reply's file from the card's thread and from the Crewmate tab", async () => {
    const h = await crewmateCard();
    h.supervisor.cardActions.replyToCard(
      h.card.id,
      "Here it is",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      attachedPdf,
    );
    await tick();
    const line = h.supervisor.cards.thread(h.card.id).messages.at(-1);
    const steer = h.tasks.timeline(h.taskId).findLast((event) => event.kind === "steered");
    if (!steer) throw new Error("the reply was not delivered");
    const [tab] = transcriptLines([], "", [steer], [], false);
    const tabFiles = tab && "files" in tab ? tab.files : undefined;
    for (const file of [line?.files?.[0], tabFiles?.[0]]) {
      const { owner, number } = opener(file);
      const read: Read = (n, offset) => h.tasks.capture.sentFile(owner, n, offset);
      expect((await whole(read, number)).equals(PDF)).toBe(true);
    }
    expect(JSON.stringify([line?.files, tabFiles])).not.toContain("attachments");
  });

  it("opens a choice's file from the past card and from the conversation", async () => {
    const h = await crewmateCard();
    h.supervisor.cardActions.act(h.card.id, "read", "chrome", {
      answers: [],
      attachedFiles: attachedPdf,
    });
    await tick();
    const carried = h.supervisor.cards.past(h.card.id)?.carried;
    const choice = h.tasks.capture
      .conversation()
      .rounds.find((round) => round.kind === "choice" && round.card.id === h.card.id);
    for (const file of [
      carried?.files?.[0],
      choice?.kind === "choice" ? choice.files?.[0] : null,
    ]) {
      const { owner, number } = opener(file ?? undefined);
      const read: Read = (n, offset) => h.tasks.capture.sentFile(owner, n, offset);
      expect((await whole(read, number)).equals(PDF)).toBe(true);
    }
  });

  // The captain's choice on the maintainers' review of #3730: an older build keeps showing a
  // card choice sent with a file. It reads the choice strictly, as written out here from main.
  it("saves a choice sent with files as a released build still reads it", async () => {
    const h = await crewmateCard();
    h.supervisor.cardActions.act(h.card.id, "read", "chrome", {
      answers: [],
      files: [{ name: "build.log", text: LOG }],
      attachedFiles: attachedPdf,
    });
    await tick();
    const releasedRow = z.object({
      name: z.string(),
      bytes: z.number(),
      pasted: z.literal(true).optional(),
    });
    const releasedCarried = z.strictObject({
      notes: cardNotesSchema.optional(),
      files: z.string().optional(),
      pictures: z.array(attachmentRefSchema).optional(),
      keptFiles: z.array(keptFileRefSchema).optional(),
      sentFiles: z.array(releasedRow).min(1).optional(),
    });
    const releasedAction = cardActionPayloadSchema.extend({ carried: releasedCarried }).strict();
    const saved = h.db
      .prepare("SELECT payload_json FROM card_observations WHERE kind = 'action'")
      .get() as { payload_json: string };
    const resolved = h.tasks.timeline(h.taskId).findLast((event) => event.kind === "card_resolved");
    const rows = [
      { name: "build.log", bytes: Buffer.byteLength(LOG) },
      { name: "report.pdf", bytes: PDF.length },
    ];
    expect(releasedAction.parse(JSON.parse(saved.payload_json)).carried.sentFiles).toEqual(rows);
    expect(releasedCarried.parse(resolved?.data?.carried).sentFiles).toEqual(rows);

    // This build opens both rows, the dropped text too, which `keptFiles` never names.
    const [text, pdf] = h.supervisor.cards.past(h.card.id)?.carried?.files ?? [];
    for (const [file, bytes] of [
      [text, Buffer.from(LOG)],
      [pdf, PDF],
    ] as const) {
      const { owner, number } = opener(file);
      const read: Read = (n, offset) => h.tasks.capture.sentFile(owner, n, offset);
      expect((await whole(read, number)).equals(bytes)).toBe(true);
    }
    // The rows a view reads of the task say nothing of where a copy is kept.
    const protocol = new TaskProtocol({
      tasks: h.tasks,
      repos: { get: () => undefined },
      cards: { listOpen: () => [], snapshot: () => [] },
      broadcastEvent: () => {},
      emit: () => {},
      now: () => Date.now(),
      coalesceMs: 0,
      timeline: new TaskTimeline({ tasks: h.tasks }),
    });
    const viewed = protocol
      .detail(h.taskId)
      .events.findLast((event) => event.kind === "card_resolved");
    expect(viewed?.data).toHaveProperty("carried.sentFiles", rows);
  });

  it("says a copy that is gone is gone", async () => {
    const h = await message({ text: "Read this", attachedFiles: attachedPdf });
    rmSync(h.copyOf(1));
    expect(await h.read(0)(1, 0)).toEqual({ state: "gone" });
  });

  it("says a file kept as a reference stays where it was sent from, reading nothing", async () => {
    const h = await message({
      text: "Read this",
      attachedFiles: [
        {
          kind: "reference",
          name: "recording.mov",
          path: "/nowhere/recording.mov",
          bytes: 40 * 1024 * 1024,
          sha256: sha(PDF),
        },
      ],
    });
    expect(await h.read(0)(1, 0)).toEqual({ state: "reference" });
  });

  it("gives a paste no way to open, and refuses one asked for by its number", async () => {
    const h = await message({ text: "", files: [{ text: LOG }], attachedFiles: attachedPdf });
    expect(h.files[0]).not.toHaveProperty("open");
    await expect(h.read(1)(1, 0)).rejects.toThrow("No file was sent there.");
    expect((await whole(h.read(1), 2)).equals(PDF)).toBe(true);
  });

  it("leaves a line saved before its copy was recorded as a name and size", async () => {
    const h = await crewmateCard();
    h.supervisor.cardActions.replyToCard(
      h.card.id,
      "Here it is",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      attachedPdf,
    );
    await tick();
    // What an older home wrote for the same line.
    h.db
      .prepare("UPDATE card_messages SET files_json = ? WHERE who = 'captain'")
      .run(JSON.stringify([{ name: "report.pdf", bytes: PDF.length }]));
    const line = h.supervisor.cards.thread(h.card.id).messages.at(-1);
    expect(line?.files).toEqual([{ name: "report.pdf", bytes: PDF.length }]);
    await expect(
      h.tasks.capture.sentFile({ kind: "card-message", id: line?.id ?? 0 }, 1, 0),
    ).rejects.toThrow("No file was sent there.");
  });
});

describe("formal verification: the bytes opened are the bytes sent", () => {
  const SEED = 20261230;
  const CASES = 40;
  const P = CARD_FILE_PIECE_BYTES;

  it("answers each kept file whole and exact, and none of a copy that no longer holds it", async () => {
    const next = seededRandom(SEED);
    const sizes = [1, 2, 3, 4095, P - 1, P, P + 1, 2 * P, 2 * P + 7];
    const names = ["report.pdf", "Q4 budget été.xlsx", "archive (1).zip", "no-extension"];
    const damages = ["gone", "flipped", "shorter", "longer", "linked"] as const;
    for (let c = 0; c < CASES; c++) {
      const count = 1 + Math.floor(next() * 3);
      const originals = Array.from({ length: count }, () => {
        const size = next() < 0.4 ? pickFrom(next, sizes) : 1 + Math.floor(next() * 5000);
        const bytes = Buffer.alloc(size);
        for (let at = 0; at < size; at += 997) bytes[at] = Math.floor(next() * 256);
        bytes[size - 1] = Math.floor(next() * 256);
        return { name: pickFrom(next, names), bytes };
      });
      // A paste ahead of the files shifts every number by one.
      const pasted = next() < 0.3;
      const h = await message({
        text: `Case ${c}`,
        ...(pasted ? { files: [{ text: LOG }] } : {}),
        attachedFiles: originals.map((o) => ({ name: o.name, data: o.bytes.toString("base64") })),
      });
      const first = pasted ? 1 : 0;
      for (const [index, original] of originals.entries()) {
        const read = h.read(first + index);
        const opened = await whole(read, first + index + 1);
        expect(opened.equals(original.bytes), `case ${c} file ${index + 1}`).toBe(true);
      }
      const beyond = first + count + 1;
      await expect(h.read(first)(beyond, 0)).rejects.toThrow("No file was sent there.");

      const index = Math.floor(next() * count);
      const number = first + index + 1;
      const original = originals[index]?.bytes as Buffer;
      const path = h.copyOf(number);
      const damage = pickFrom(next, damages);
      if (damage === "gone") rmSync(path);
      if (damage === "flipped") {
        const flipped = Buffer.from(original);
        const at = Math.floor(next() * flipped.length);
        flipped[at] = (flipped[at] ?? 0) ^ 1;
        writeFileSync(path, flipped);
      }
      if (damage === "shorter") truncateSync(path, original.length - 1);
      if (damage === "longer") truncateSync(path, original.length + 1);
      if (damage === "linked") {
        const elsewhere = join(h.home, "elsewhere");
        writeFileSync(elsewhere, original);
        rmSync(path);
        symlinkSync(elsewhere, path);
      }
      expect(await h.read(first + index)(number, 0), `case ${c} ${damage}`).toEqual({
        state: damage === "gone" ? "gone" : "changed",
      });
      // A read already under way meets the change at its next piece.
      if (damage === "shorter" || damage === "longer") {
        const later = await h.read(first + index)(number, original.length - 1);
        expect(later, `case ${c} ${damage}, later piece`).toEqual({ state: "changed" });
      }
    }
  }, 60_000);
});
