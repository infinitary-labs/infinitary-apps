/**
 * Isolated fault, durability and read-cost regressions for the inbox log (#3219):
 * chmod failures must fail before writing payload bytes so no unacknowledged
 * record or missing wake can occur, permissions stay 0600, retained request-id
 * digests fsync before the active inbox folder is deleted, and appending notes
 * or handled batches avoids full-file re-reads.
 */

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { appendFileSync, chmodSync, existsSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { platformProfile } from "@shared/platform";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../../tests/helpers/scratchDirs";
import * as platform from "../../platform";
import { Inbox } from "./inbox";

const hooks = vi.hoisted(() => ({
  realOpen: undefined as typeof fs.openSync | undefined,
  realClose: undefined as typeof fs.closeSync | undefined,
  realWrite: undefined as typeof fs.writeFileSync | undefined,
  realChmod: undefined as typeof fs.chmodSync | undefined,
  realRead: undefined as typeof fs.readFileSync | undefined,
  realFsync: undefined as typeof fs.fsyncSync | undefined,
  realRm: undefined as typeof fs.rmSync | undefined,
}));

// Observe real filesystem reads/syncs and inject chmod failures on isolated scratch files only.
vi.mock("node:fs", async (load) => {
  const actual = await load<typeof import("node:fs")>();
  hooks.realOpen = actual.openSync;
  hooks.realClose = actual.closeSync;
  hooks.realWrite = actual.writeFileSync;
  hooks.realChmod = actual.chmodSync;
  hooks.realRead = actual.readFileSync;
  hooks.realFsync = actual.fsyncSync;
  hooks.realRm = actual.rmSync;
  return {
    ...actual,
    openSync: vi.fn(actual.openSync),
    closeSync: vi.fn(actual.closeSync),
    writeFileSync: vi.fn(actual.writeFileSync),
    readFileSync: vi.fn(actual.readFileSync),
    chmodSync: vi.fn(actual.chmodSync),
    fsyncSync: vi.fn(actual.fsyncSync),
    rmSync: vi.fn(actual.rmSync),
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  if (hooks.realOpen) vi.mocked(fs.openSync).mockImplementation(hooks.realOpen);
  if (hooks.realClose) vi.mocked(fs.closeSync).mockImplementation(hooks.realClose);
  if (hooks.realWrite) vi.mocked(fs.writeFileSync).mockImplementation(hooks.realWrite);
  if (hooks.realChmod) vi.mocked(fs.chmodSync).mockImplementation(hooks.realChmod);
  if (hooks.realRead) vi.mocked(fs.readFileSync).mockImplementation(hooks.realRead);
  if (hooks.realFsync) vi.mocked(fs.fsyncSync).mockImplementation(hooks.realFsync);
  if (hooks.realRm) vi.mocked(fs.rmSync).mockImplementation(hooks.realRm);
  vi.mocked(fs.openSync).mockClear();
  vi.mocked(fs.closeSync).mockClear();
  vi.mocked(fs.writeFileSync).mockClear();
  vi.mocked(fs.chmodSync).mockClear();
  vi.mocked(fs.readFileSync).mockClear();
  vi.mocked(fs.fsyncSync).mockClear();
  vi.mocked(fs.rmSync).mockClear();
});

function makeInbox() {
  const root = scratchDir("inbox-faults-");
  const dir = join(root, "integrations", "inbox");
  let clock = Date.UTC(2026, 9, 24, 17, 0);
  let wakes = 0;
  const open = () => {
    const inbox = new Inbox({
      dir,
      dataDir: root,
      defaultDataDir: root,
      command: join(root, "infinitary-axi"),
      linkDir: join(root, "bin"),
      now: () => ++clock,
    });
    inbox.wakeThrough({
      dropped: () => {
        wakes += 1;
      },
      listening: () => 1,
      added: () => {},
    });
    return inbox;
  };
  const inbox = open();
  inbox.turnOn();
  return {
    root,
    dir,
    logPath: join(dir, "events.jsonl"),
    ledgerPath: join(root, "integrations", "inbox-request-ids.jsonl"),
    inbox,
    open,
    wakes: () => wakes,
  };
}

describe("inbox fault consistency, sync ordering and read cost", () => {
  // A chmodSync error must fail before appending payload bytes so note() never leaves an
  // unacknowledged record on disk whose retry returns duplicate with no immediate wake (#3219).
  it("fails before writing payload when chmod fails, avoiding unacknowledged records and preserving 0600 mode", () => {
    const { logPath, inbox, wakes } = makeInbox();
    const failLogChmod = () => {
      vi.mocked(fs.chmodSync).mockImplementation((file, mode) => {
        if (String(file) === logPath)
          throw Object.assign(new Error("EIO on chmod"), { code: "EIO" });
        return hooks.realChmod!(file, mode);
      });
    };
    const restoreChmod = () => {
      vi.mocked(fs.chmodSync).mockImplementation(hooks.realChmod!);
    };

    // Fresh inbox (events.jsonl does not exist yet): chmod failure writes no event and wakes 0 times.
    failLogChmod();
    expect(() =>
      inbox.door.note({ text: "Synthetic first note", requestId: "chmod-fresh-1" }),
    ).toThrow("EIO");
    restoreChmod();

    expect(wakes()).toBe(0);
    expect(inbox.door.receipts(0).receipts).toEqual([]);

    const first = inbox.door.note({ text: "Synthetic first note", requestId: "chmod-fresh-1" });
    expect(first).toMatchObject({ recorded: true });
    expect(first.duplicate).toBeUndefined();
    expect(wakes()).toBe(1);
    expect(inbox.door.receipts(0).receipts).toHaveLength(1);
    expect(statSync(logPath).mode & 0o777).toBe(0o600);

    // Existing log loosened to 0644: chmod failure still writes no second event; recovery tightens back to 0600.
    chmodSync(logPath, 0o644);
    failLogChmod();
    expect(() =>
      inbox.door.note({ text: "Synthetic second note", requestId: "chmod-existing-2" }),
    ).toThrow("EIO");
    restoreChmod();

    expect(wakes()).toBe(1);
    expect(inbox.door.receipts(0).receipts).toHaveLength(1);

    const second = inbox.door.note({
      text: "Synthetic second note",
      requestId: "chmod-existing-2",
    });
    expect(second).toMatchObject({ recorded: true });
    expect(second.duplicate).toBeUndefined();
    expect(wakes()).toBe(2);
    expect(inbox.door.receipts(0).receipts).toHaveLength(2);
    expect(statSync(logPath).mode & 0o777).toBe(0o600);

    // Direct Inbox.handled() still propagates chmod errors without appending a partial receipt.
    failLogChmod();
    expect(() => inbox.handled([first.event], Date.UTC(2026, 9, 24, 17, 5))).toThrow("EIO");
    restoreChmod();
    expect(inbox.door.receipts(0).receipts.filter((row) => row.state === "handled")).toEqual([]);

    inbox.handled([first.event], Date.UTC(2026, 9, 24, 17, 5));
    expect(inbox.door.receipts(0).receipts.filter((row) => row.state === "handled")).toHaveLength(
      1,
    );
  });

  // Retained request-id digests and their parent directory entry must be synced to disk
  // before rmSync deletes the active inbox folder, including on retries after fsync failures (#3219).
  it("fsyncs retained request-id digests and parent directory before deleting the inbox folder and isolates torn ledger tails", () => {
    const { dir, ledgerPath, inbox, open, wakes } = makeInbox();
    const ledgerDir = dirname(ledgerPath);
    const first = inbox.door.note({ text: "Sync before delete", requestId: "sync-req-1" });
    expect(first.recorded).toBe(true);
    expect(wakes()).toBe(1);

    const order: string[] = [];
    const fdKinds = new Map<number, "file" | "dir">();
    vi.mocked(fs.openSync).mockImplementation((file, flags, mode) => {
      const fd = hooks.realOpen!(file, flags, mode);
      if (String(file) === ledgerPath) fdKinds.set(fd, "file");
      else if (String(file) === ledgerDir) fdKinds.set(fd, "dir");
      return fd;
    });
    vi.mocked(fs.fsyncSync).mockImplementation((fd) => {
      const kind = fdKinds.get(fd);
      if (kind === "dir") order.push("fsync-dir");
      else order.push("fsync-file");
      return hooks.realFsync!(fd);
    });
    vi.mocked(fs.rmSync).mockImplementation((target, options) => {
      if (String(target) === dir) order.push("rm-dir");
      return hooks.realRm!(target, options);
    });

    inbox.delete();
    expect(order).toEqual(["fsync-file", "fsync-dir", "rm-dir"]);
    expect(existsSync(dir)).toBe(false);
    expect(statSync(ledgerPath).mode & 0o777).toBe(0o600);

    // Same Inbox instance after a torn trailing fragment is left in inbox-request-ids.jsonl.
    inbox.turnOn();
    appendFileSync(ledgerPath, '{"sha256":"torn', { mode: 0o600 });
    const second = inbox.door.note({ text: "After torn ledger", requestId: "sync-req-2" });
    expect(second.recorded).toBe(true);
    order.length = 0;
    inbox.delete();
    expect(order).toEqual(["fsync-file", "fsync-dir", "rm-dir"]);

    const reopened = open();
    reopened.turnOn();
    expect(reopened.door.note({ text: "Retry 1", requestId: "sync-req-1" })).toMatchObject({
      event: first.event,
      at: first.at,
      recorded: false,
      duplicate: true,
    });
    expect(reopened.door.note({ text: "Retry 2", requestId: "sync-req-2" })).toMatchObject({
      event: second.event,
      at: second.at,
      recorded: false,
      duplicate: true,
    });

    // Separate file-fsync EIO twice: state stays intact, 3rd attempt syncs both and deletes,
    // and restart returns identical event/at without waking.
    const fileFailNote = reopened.door.note({
      text: "Retry file fsync",
      requestId: "sync-req-file",
    });
    expect(fileFailNote.recorded).toBe(true);
    const wakesBeforeFileRetry = wakes();
    let fileFsyncFailures = 0;
    order.length = 0;
    vi.mocked(fs.fsyncSync).mockImplementation((fd) => {
      const kind = fdKinds.get(fd);
      if (kind === "file" && fileFsyncFailures < 2) {
        fileFsyncFailures += 1;
        order.push("fsync-file-fail");
        throw Object.assign(new Error("EIO on file fsync"), { code: "EIO" });
      }
      order.push(kind === "dir" ? "fsync-dir" : "fsync-file");
      return hooks.realFsync!(fd);
    });
    expect(() => reopened.delete()).toThrow("EIO");
    expect(() => reopened.delete()).toThrow("EIO");
    expect(existsSync(dir)).toBe(true);
    expect(reopened.kept).toBe(true);
    reopened.delete();
    expect(order).toEqual([
      "fsync-file-fail",
      "fsync-file-fail",
      "fsync-file",
      "fsync-dir",
      "rm-dir",
    ]);
    expect(existsSync(dir)).toBe(false);
    const afterFileRetry = open();
    afterFileRetry.turnOn();
    expect(
      afterFileRetry.door.note({ text: "Dup file retry", requestId: "sync-req-file" }),
    ).toEqual({
      event: fileFailNote.event,
      at: fileFailNote.at,
      recorded: false,
      duplicate: true,
      listening: 1,
    });
    expect(wakes()).toBe(wakesBeforeFileRetry);

    // Separate dir-fsync EIO twice: state stays intact, 3rd attempt syncs both and deletes,
    // and restart returns identical event/at without waking.
    const third = afterFileRetry.door.note({ text: "Retry dir fsync", requestId: "sync-req-3" });
    expect(third.recorded).toBe(true);
    const wakesBeforeDirRetry = wakes();
    let dirFsyncFailures = 0;
    order.length = 0;
    vi.mocked(fs.fsyncSync).mockImplementation((fd) => {
      const kind = fdKinds.get(fd);
      if (kind === "dir" && dirFsyncFailures < 2) {
        dirFsyncFailures += 1;
        order.push("fsync-dir-fail");
        throw Object.assign(new Error("EIO on dir fsync"), { code: "EIO" });
      }
      order.push(kind === "dir" ? "fsync-dir" : "fsync-file");
      return hooks.realFsync!(fd);
    });
    expect(() => afterFileRetry.delete()).toThrow("EIO");
    expect(() => afterFileRetry.delete()).toThrow("EIO");
    expect(existsSync(dir)).toBe(true);
    expect(afterFileRetry.kept).toBe(true);
    afterFileRetry.delete();
    expect(order).toEqual([
      "fsync-file",
      "fsync-dir-fail",
      "fsync-file",
      "fsync-dir-fail",
      "fsync-file",
      "fsync-dir",
      "rm-dir",
    ]);
    expect(existsSync(dir)).toBe(false);
    const afterDirRetry = open();
    afterDirRetry.turnOn();
    expect(afterDirRetry.door.note({ text: "Dup dir retry", requestId: "sync-req-3" })).toEqual({
      event: third.event,
      at: third.at,
      recorded: false,
      duplicate: true,
      listening: 1,
    });
    expect(wakes()).toBe(wakesBeforeDirRetry);

    // Open/close errors on parent directory must abort before rmSync.
    vi.mocked(fs.fsyncSync).mockImplementation(hooks.realFsync!);
    const openCloseNote = afterDirRetry.door.note({
      text: "Open/close fault",
      requestId: "sync-req-open-close",
    });
    expect(openCloseNote.recorded).toBe(true);
    vi.mocked(fs.openSync).mockImplementationOnce((file, flags, mode) =>
      hooks.realOpen!(file, flags, mode),
    );
    vi.mocked(fs.openSync).mockImplementation((file, flags, mode) => {
      if (String(file) === ledgerDir)
        throw Object.assign(new Error("EIO on dir open"), { code: "EIO" });
      const fd = hooks.realOpen!(file, flags, mode);
      if (String(file) === ledgerPath) fdKinds.set(fd, "file");
      return fd;
    });
    expect(() => afterDirRetry.delete()).toThrow("EIO on dir open");
    expect(existsSync(dir)).toBe(true);

    vi.mocked(fs.openSync).mockImplementation((file, flags, mode) => {
      const fd = hooks.realOpen!(file, flags, mode);
      if (String(file) === ledgerPath) fdKinds.set(fd, "file");
      else if (String(file) === ledgerDir) fdKinds.set(fd, "dir");
      return fd;
    });
    vi.mocked(fs.closeSync).mockImplementation((fd) => {
      const kind = fdKinds.get(fd);
      hooks.realClose!(fd);
      if (kind === "dir") throw Object.assign(new Error("EIO on dir close"), { code: "EIO" });
    });
    expect(() => afterDirRetry.delete()).toThrow("EIO on dir close");
    expect(existsSync(dir)).toBe(true);
    vi.mocked(fs.closeSync).mockImplementation(hooks.realClose!);

    // Windows platform boundary: EPERM/EINVAL/EISDIR on directory fsyncSync are tolerated
    // while EIO and open/close errors still abort before removing the inbox folder.
    vi.spyOn(platform, "hostPlatformProfile").mockReturnValue(platformProfile("win32"));
    for (const code of ["EPERM", "EINVAL", "EISDIR"] as const) {
      const winInbox = open();
      winInbox.turnOn();
      expect(
        winInbox.door.note({ text: `Win ${code}`, requestId: `sync-win-${code}` }).recorded,
      ).toBe(true);
      vi.mocked(fs.fsyncSync).mockImplementation((fd) => {
        if (fdKinds.get(fd) === "dir")
          throw Object.assign(new Error(`${code} on win dir fsync`), { code });
        return hooks.realFsync!(fd);
      });
      winInbox.delete();
      expect(existsSync(dir)).toBe(false);
    }
    const winEioInbox = open();
    winEioInbox.turnOn();
    expect(winEioInbox.door.note({ text: "Win EIO", requestId: "sync-win-eio" }).recorded).toBe(
      true,
    );
    vi.mocked(fs.fsyncSync).mockImplementation((fd) => {
      if (fdKinds.get(fd) === "dir")
        throw Object.assign(new Error("EIO on win dir fsync"), { code: "EIO" });
      return hooks.realFsync!(fd);
    });
    expect(() => winEioInbox.delete()).toThrow("EIO on win dir fsync");
    expect(existsSync(dir)).toBe(true);
    vi.mocked(fs.fsyncSync).mockImplementation(hooks.realFsync!);
    vi.restoreAllMocks();
    winEioInbox.delete();
    expect(existsSync(dir)).toBe(false);

    // Existing 0644 ledger must be tightened to 0600 before appending new digests,
    // without unlocking a read-only (0400) ledger.
    const permInbox = open();
    permInbox.turnOn();
    const fourth = permInbox.door.note({ text: "Existing ledger perm", requestId: "sync-req-4" });
    expect(fourth.recorded).toBe(true);
    chmodSync(ledgerPath, 0o400);
    const chmodSpy = vi.mocked(fs.chmodSync);
    chmodSpy.mockClear();
    expect(() => permInbox.delete()).toThrow();
    expect(chmodSpy.mock.calls.some(([file]) => String(file) === ledgerPath)).toBe(false);
    expect(statSync(ledgerPath).mode & 0o777).toBe(0o400);

    chmodSync(ledgerPath, 0o644);
    vi.mocked(fs.chmodSync).mockImplementation((file, mode) => {
      if (String(file) === ledgerPath)
        throw Object.assign(new Error("EIO on ledger chmod"), { code: "EIO" });
      return hooks.realChmod!(file, mode);
    });
    expect(() => permInbox.delete()).toThrow("EIO");
    expect(existsSync(dir)).toBe(true);
    vi.mocked(fs.chmodSync).mockImplementation(hooks.realChmod!);
    permInbox.delete();
    expect(existsSync(dir)).toBe(false);
    expect(statSync(ledgerPath).mode & 0o777).toBe(0o600);
  });

  // Appending a note or a batch of handled receipts must reuse the initial log read instead of
  // re-reading events.jsonl per append, while preserving torn-line separation (#3219).
  it("reads events.jsonl once per note or 100-item handled batch and preserves torn-line separation", () => {
    const { logPath, ledgerPath, inbox, open } = makeInbox();
    // Pre-seed an existing retained ledger so zero-ledger-read checks observe real file state.
    expect(inbox.door.note({ text: "pre-seed", requestId: "pre-seed-0" }).recorded).toBe(true);
    inbox.delete();
    inbox.turnOn();

    const seed = inbox.door.note({ text: "seed", requestId: "seed-0" });
    const baseItem = JSON.parse(hooks.realRead!(logPath, "utf8").trim()) as Record<string, unknown>;
    const count = 1000;
    const rows = Array.from({ length: count }, (_, index) => ({
      ...baseItem,
      seq: index + 1,
      id: `ev-${(index + 1).toString(16).padStart(12, "0")}`,
      request_id: `synthetic-req-${String(index).padStart(5, "0")}`,
      text: "T".repeat(900),
    }));
    writeFileSync(logPath, `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`, {
      mode: 0o600,
    });
    expect(seed.recorded).toBe(true);

    const measure = <T>(fn: () => T) => {
      const readSpy = vi.mocked(fs.readFileSync);
      readSpy.mockClear();
      const result = fn();
      let activeReads = 0;
      let ledgerReads = 0;
      for (let i = 0; i < readSpy.mock.calls.length; i++) {
        const target = String(readSpy.mock.calls[i]?.[0] ?? "");
        const returned = readSpy.mock.results[i];
        if (target === logPath && returned?.type === "return") {
          activeReads += 1;
        } else if (target === ledgerPath) {
          ledgerReads += 1;
        }
      }
      return { result, activeReads, ledgerReads };
    };

    const unique = measure(() =>
      inbox.door.note({ text: "New unique note", requestId: "cost-unique" }),
    );
    expect(unique.result.recorded).toBe(true);
    expect(unique.activeReads).toBe(1);
    expect(unique.ledgerReads).toBe(1);

    const activeDup = measure(() =>
      inbox.door.note({ text: "Duplicate note", requestId: "cost-unique" }),
    );
    expect(activeDup.result.duplicate).toBe(true);
    expect(activeDup.activeReads).toBe(1);
    expect(activeDup.ledgerReads).toBe(0);

    const noId = measure(() => inbox.door.note({ text: "Plain note without request id" }));
    expect(noId.result.recorded).toBe(true);
    expect(noId.activeReads).toBe(1);
    expect(noId.ledgerReads).toBe(0);

    const batchIds = rows.slice(0, 100).map((row) => row.id);
    const batch = measure(() => inbox.handled(batchIds, Date.UTC(2026, 9, 24, 17, 10)));
    expect(batch.activeReads).toBe(1);
    expect(batch.ledgerReads).toBe(0);
    expect(inbox.door.receipts(count + 2).receipts).toHaveLength(100);

    // Torn trailing fragment in active events.jsonl: single read still isolates both handled batch and note.
    appendFileSync(logPath, '{"seq":9999,"ty', { mode: 0o600 });
    const tornHandled = measure(() =>
      inbox.handled([rows[100]!.id, rows[101]!.id], Date.UTC(2026, 9, 24, 17, 11)),
    );
    expect(tornHandled.activeReads).toBe(1);
    const handledAfterTorn = inbox.door
      .receipts(count + 102)
      .receipts.filter((row) => row.state === "handled");
    expect(handledAfterTorn.map((row) => row.event)).toEqual([rows[100]!.id, rows[101]!.id]);

    appendFileSync(logPath, '{"seq":10000,"unterminated', { mode: 0o600 });
    const tornNote = measure(() =>
      inbox.door.note({ text: "After torn tail", requestId: "cost-after-torn" }),
    );
    expect(tornNote.result.recorded).toBe(true);
    expect(tornNote.activeReads).toBe(1);
    expect(
      inbox.door.receipts(count + 104).receipts.some((row) => row.event === tornNote.result.event),
    ).toBe(true);

    // Delete and reopen: torn-tail note is preserved and recognized as duplicate via retained ledger.
    inbox.delete();
    const reopened = open();
    reopened.turnOn();
    const afterDeleteDup = measure(() =>
      reopened.door.note({ text: "Retry after delete", requestId: "cost-after-torn" }),
    );
    expect(afterDeleteDup.result).toMatchObject({
      event: tornNote.result.event,
      at: tornNote.result.at,
      recorded: false,
      duplicate: true,
    });
    expect(afterDeleteDup.activeReads).toBe(0);
    expect(afterDeleteDup.ledgerReads).toBe(1);
  });

  // Ledger write EIO after open, non-Windows directory sync EPERM/EINVAL/EISDIR, and file-sync
  // EPERM/EINVAL/EISDIR in both profiles must abort delete before rmSync with state intact (#3219).
  it("aborts delete on ledger write EIO, non-Windows dir EPERM/EINVAL/EISDIR, and file-sync EPERM/EINVAL/EISDIR in both profiles", () => {
    const verifyRetry = (
      label: string,
      setupFault: (fdKinds: Map<number, "file" | "dir">, ledgerPath: string) => void,
    ) => {
      const { dir, logPath, ledgerPath, inbox, open, wakes } = makeInbox();
      const ledgerDir = dirname(ledgerPath);
      const reqId = `mutant-${label}`;
      const note = inbox.door.note({ text: `Body ${label}`, requestId: reqId });
      expect(note.recorded).toBe(true);
      const wakesAfterFirst = wakes();
      const activeBefore = hooks.realRead!(logPath, "utf8");

      const fdKinds = new Map<number, "file" | "dir">();
      vi.mocked(fs.openSync).mockImplementation((file, flags, mode) => {
        const fd = hooks.realOpen!(file, flags, mode);
        if (String(file) === ledgerPath) fdKinds.set(fd, "file");
        else if (String(file) === ledgerDir) fdKinds.set(fd, "dir");
        return fd;
      });
      const rmSpy = vi.mocked(fs.rmSync);
      rmSpy.mockClear();
      setupFault(fdKinds, ledgerPath);

      expect(() => inbox.delete(), label).toThrow();
      expect(
        rmSpy.mock.calls.some(([target]) => String(target) === dir),
        label,
      ).toBe(false);
      expect(existsSync(dir), label).toBe(true);
      expect(hooks.realRead!(logPath, "utf8"), label).toBe(activeBefore);

      vi.mocked(fs.writeFileSync).mockImplementation(hooks.realWrite!);
      vi.mocked(fs.fsyncSync).mockImplementation(hooks.realFsync!);
      inbox.delete();
      expect(existsSync(dir), label).toBe(false);

      const sha = createHash("sha256").update(reqId).digest("hex");
      const entries = hooks.realRead!(ledgerPath, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { sha256: string; id: string; at: number })
        .filter((entry) => entry.sha256 === sha);
      expect(entries, label).toHaveLength(1);

      const reopened = open();
      reopened.turnOn();
      expect(reopened.door.note({ text: `Retry ${label}`, requestId: reqId }), label).toEqual({
        event: note.event,
        at: note.at,
        recorded: false,
        duplicate: true,
        listening: 1,
      });
      expect(wakes(), label).toBe(wakesAfterFirst);
    };

    // 1. EIO on actual ledger write (writeFileSync on open fd), not fsyncSync.
    verifyRetry("write-eio", (fdKinds) => {
      vi.mocked(fs.writeFileSync).mockImplementation((fileOrFd, data, options) => {
        if (typeof fileOrFd === "number" && fdKinds.get(fileOrFd) === "file") {
          throw Object.assign(new Error("EIO on ledger write"), { code: "EIO" });
        }
        return hooks.realWrite!(fileOrFd, data, options);
      });
    });

    // 2. Non-Windows directory fsync EPERM/EINVAL/EISDIR must abort before rmSync.
    for (const code of ["EPERM", "EINVAL", "EISDIR"] as const) {
      vi.spyOn(platform, "hostPlatformProfile").mockReturnValue(platformProfile("linux"));
      verifyRetry(`linux-dir-${code}`, (fdKinds) => {
        vi.mocked(fs.fsyncSync).mockImplementation((fd) => {
          if (fdKinds.get(fd) === "dir")
            throw Object.assign(new Error(`${code} on dir fsync`), { code });
          return hooks.realFsync!(fd);
        });
      });
      vi.restoreAllMocks();
    }

    // 3. File fsync EPERM/EINVAL/EISDIR in both non-Windows and Windows profiles must abort.
    for (const targetOs of ["linux", "win32"] as const) {
      for (const code of ["EPERM", "EINVAL", "EISDIR"] as const) {
        vi.spyOn(platform, "hostPlatformProfile").mockReturnValue(platformProfile(targetOs));
        verifyRetry(`${targetOs}-file-${code}`, (fdKinds) => {
          vi.mocked(fs.fsyncSync).mockImplementation((fd) => {
            if (fdKinds.get(fd) === "file")
              throw Object.assign(new Error(`${code} on file fsync`), { code });
            return hooks.realFsync!(fd);
          });
        });
        vi.restoreAllMocks();
      }
    }
  });
});
