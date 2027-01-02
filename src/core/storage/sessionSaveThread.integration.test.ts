/**
 * #3070: a session's saves run on a thread of their own, so a disk busy with
 * other programs' writes holds that thread, never the app. What the save on
 * the main thread gave stays: the lines keep their order, a failed save
 * leaves nothing in the file, and whoever must have a save can wait for it.
 */
import * as fs from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { holdFile } from "../../../tests/helpers/heldFile";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type SessionSaveOutcome, SessionSaveThread, sessionSaverCore } from "./sessionSaveThread";

const line = (id: string, text: string) =>
  `${JSON.stringify({ type: "message", id, parentId: null, timestamp: "2026-12-28T09:41:07.312Z", message: { role: "user", content: [{ type: "text", text }] } })}\n`;
const FIRST = line("a1b2c3d4", "Rebase the footer fix – it’s behind main.");
const SECOND = line("b2c3d4e5", "Then run the unit tests.");
const THIRD = line("c3d4e5f6", "And report.");

const file = () => join(scratchDir("infinitary-session-saves-"), "sessions", "crew.jsonl");

let puttingBack: (() => Promise<void>) | undefined;
afterEach(async () => {
  await puttingBack?.();
  puttingBack = undefined;
});

/** Asks for the saves in one go, and answers what each was told, once all were. */
async function saved(
  thread: SessionSaveThread,
  ...asks: Parameters<SessionSaveThread["save"]>[0][]
) {
  const told: SessionSaveOutcome[] = [];
  for (const ask of asks) thread.save(ask, (outcome) => told.push(outcome));
  expect(told, "no save is told before it was asked for").toEqual([]);
  await thread.settling();
  return told;
}

describe("a session's saves", () => {
  it("makes the file with the first one, and tells where each one's text starts", async () => {
    const thread = new SessionSaveThread();
    const crew = file();
    const told = await saved(
      thread,
      { file: crew, text: FIRST, first: true },
      { file: crew, text: SECOND },
      { file: crew, text: THIRD },
    );
    const text = fs.readFileSync(crew);
    expect(text.toString()).toBe(FIRST + SECOND + THIRD);
    expect(told).toEqual([
      { offset: 0 },
      { offset: text.indexOf(SECOND) },
      { offset: text.indexOf(THIRD) },
    ]);
    expect(thread.settling(), "nothing is left to wait for").toBeUndefined();
  });

  it("never writes over a file another conversation made first", async () => {
    const crew = file();
    const thread = new SessionSaveThread();
    await saved(thread, { file: crew, text: FIRST, first: true });
    const [again] = await saved(thread, { file: crew, text: SECOND, first: true });
    expect(again).toMatchObject({ error: { code: "EEXIST" } });
    expect(fs.readFileSync(crew, "utf8")).toBe(FIRST);
  });

  it("holds its own thread while the disk holds the file, and the main thread goes on", async () => {
    const crew = file();
    const thread = new SessionSaveThread();
    await saved(thread, { file: crew, text: FIRST, first: true });
    const held = await holdFile(crew);
    puttingBack = held.putBack;

    const saving = saved(thread, { file: crew, text: SECOND }, { file: crew, text: THIRD });
    const waits = thread.settling(crew);
    expect(
      thread.settling(`${crew}.other`),
      "another file's reader waits for none",
    ).toBeUndefined();
    expect(await held.letGo()).toBe("let go");
    await waits;
    expect(await saving).toHaveLength(2);
    await expect.poll(held.text).toBe(FIRST + SECOND + THIRD);
  });

  it("is waited for with what its owner saves next, as it is told", async () => {
    const crew = file();
    const thread = new SessionSaveThread();
    thread.save({ file: crew, text: FIRST, first: true }, () => {
      thread.save({ file: crew, text: SECOND }, () => {});
    });
    await thread.settling(crew);
    expect(fs.readFileSync(crew, "utf8")).toBe(FIRST + SECOND);
  });

  it("lets whoever waits for it go on when its owner throws at the outcome", async () => {
    const thread = new SessionSaveThread();
    const asked = thread.save({ file: file(), text: FIRST, first: true }, () => {
      throw new Error("the owner's own fault");
    });
    const waits = thread.settling();
    expect(() => asked.wait()).toThrow("the owner's own fault");
    await waits;
  });

  it("can be waited for in place, by a caller that must have it before it goes on", async () => {
    const crew = file();
    const thread = new SessionSaveThread();
    const told: SessionSaveOutcome[] = [];
    thread.save({ file: crew, text: FIRST, first: true }, (outcome) => told.push(outcome));
    thread.save({ file: crew, text: SECOND }, (outcome) => told.push(outcome)).wait();
    expect(told).toEqual([{ offset: 0 }, { offset: Buffer.byteLength(FIRST) }]);
    expect(fs.readFileSync(crew, "utf8")).toBe(FIRST + SECOND);
    await new Promise((resolve) => setTimeout(resolve));
    expect(told, "the event loop tells neither again").toHaveLength(2);
  });

  it("fails every save its thread was lost with, and starts another thread for the next", async () => {
    const crew = file();
    const thread = new SessionSaveThread(
      'require("node:worker_threads").parentPort.once("message", () => process.exit(1));',
    );
    const lost = { error: new Error("the session save thread stopped") };
    expect(
      await saved(thread, { file: crew, text: FIRST, first: true }, { file: crew, text: SECOND }),
    ).toEqual([lost, lost]);
    const undo = { file: crew, first: false, offset: Buffer.byteLength(FIRST) };
    expect(
      await saved(thread, { file: crew, text: THIRD, undo }),
      "what an earlier save left is still to be taken back",
    ).toEqual([{ ...lost, undo }]);
  });
});

describe("a save the disk refuses part way", () => {
  /** The real file system on a disk that takes half of a write and is then full. */
  const fullDisk = {
    ...fs,
    writeFileSync: (fd: number, bytes: Uint8Array) => {
      fs.writeSync(fd, bytes, 0, Math.floor(bytes.length / 2));
      throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
    },
  } as unknown as typeof fs;
  const bytes = (text: string) => new TextEncoder().encode(text);

  it("is taken back out of the file, so the next one starts on a line of its own", () => {
    const crew = file();
    sessionSaverCore(fs)({ file: crew, bytes: bytes(FIRST), first: true });
    expect(() => sessionSaverCore(fullDisk)({ file: crew, bytes: bytes(SECOND) })).toThrow(
      "ENOSPC",
    );
    expect(sessionSaverCore(fs)({ file: crew, bytes: bytes(THIRD) })).toBe(
      Buffer.byteLength(FIRST),
    );
    expect(fs.readFileSync(crew, "utf8")).toBe(FIRST + THIRD);
  });

  it("is taken back too when the disk refuses it only as the file closes", () => {
    const crew = file();
    sessionSaverCore(fs)({ file: crew, bytes: bytes(FIRST), first: true });
    const quota = {
      ...fs,
      closeSync: (fd: number) => {
        fs.closeSync(fd);
        throw Object.assign(new Error("EDQUOT: disk quota exceeded, close"), { code: "EDQUOT" });
      },
    } as unknown as typeof fs;
    expect(() => sessionSaverCore(quota)({ file: crew, bytes: bytes(SECOND) })).toThrow("EDQUOT");
    expect(fs.readFileSync(crew, "utf8")).toBe(FIRST);
  });

  it("leaves no file when it was the first, so the conversation can still make it", () => {
    const crew = file();
    expect(() =>
      sessionSaverCore(fullDisk)({ file: crew, bytes: bytes(FIRST), first: true }),
    ).toThrow("ENOSPC");
    sessionSaverCore(fs)({ file: crew, bytes: bytes(FIRST), first: true });
    expect(fs.readFileSync(crew, "utf8")).toBe(FIRST);
  });
});
