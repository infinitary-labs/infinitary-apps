import { appendFileSync, closeSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import koffi from "koffi";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { listOpenDshSessions, readSessionLog, sessionLockHeld } from "./dshSessions";

const HEADER = (id: string, extra: Record<string, unknown> = {}) => ({
  type: "session",
  version: 4,
  id,
  createdAt: 1_700_000_000_000,
  cwd: "/home/someone/code",
  ...extra,
});

/** One zstd frame of JSONL, as DSH appends its log. */
function frame(...lines: unknown[]): Buffer {
  return zstdCompressSync(Buffer.from(lines.map((line) => `${JSON.stringify(line)}\n`).join("")));
}

/** One DSH session directory: its lock file and its log of frames. */
function session(
  home: string,
  cwdDir: string,
  dirName: string,
  id: string,
  frames: Buffer[],
  extra: Record<string, unknown> = {},
): { lock: string; log: string } {
  const dir = join(home, "sessions", cwdDir, dirName);
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, "session.lock");
  writeFileSync(lock, "");
  const log = join(dir, "session.v4.jsonl.zstd");
  writeFileSync(log, Buffer.concat([frame(HEADER(id, extra)), ...frames]));
  return { lock, log };
}

/** Holds a session's lock the way a DSH process does, until released. */
function hold(lock: string): () => void {
  const libc = koffi.load(
    process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6",
  );
  const flock = libc.func("int flock(int fd, int operation)") as (fd: number, op: number) => number;
  const fd = openSync(lock, "r+");
  if (flock(fd, 2 | 4) !== 0) throw new Error("could not take the session lock");
  return () => {
    flock(fd, 8);
    closeSync(fd);
  };
}

const title = (text: string) => ({
  type: "session/title",
  seq: 2,
  time: 1_700_000_000_500,
  data: { title: text },
});
const turnStart = (turn: number, time: number) => ({
  type: "turn/start",
  seq: turn * 10,
  time,
  data: { turn },
});
const turnEnd = (turn: number, time: number) => ({
  type: "turn/end",
  seq: turn * 10 + 1,
  time,
  data: { turn, reason: { kind: "completed" } },
});

describe("the DSH session store", () => {
  it("lists a locked session with its title, project and running turn", async () => {
    const home = scratchDir("infinitary-dsh-sessions-");
    const { lock } = session(home, "--home-someone-code--", "aaa", "session-aaa", [
      frame(title("Wireless ADB connection to tablet")),
      frame(turnStart(1, 1_700_000_001_000)),
    ]);
    const release = hold(lock);
    try {
      const sessions = await listOpenDshSessions({ DSH_HOME: home });
      expect(sessions).toEqual([
        {
          id: "session-aaa",
          title: "Wireless ADB connection to tablet",
          cwd: "/home/someone/code",
          project: "code",
          createdAt: 1_700_000_000_000,
          updatedAt: 1_700_000_001_000,
          running: true,
        },
      ]);
    } finally {
      release();
    }
  });

  it("leaves a session no DSH process holds open off the list", async () => {
    const home = scratchDir("infinitary-dsh-sessions-");
    session(home, "--home-someone-code--", "aaa", "session-aaa", [frame(title("Closed"))]);
    expect(await listOpenDshSessions({ DSH_HOME: home })).toEqual([]);
  });

  it("reads an idle session as not running, and a finished turn as not running", async () => {
    const home = scratchDir("infinitary-dsh-sessions-");
    const { lock } = session(home, "--home-someone-code--", "aaa", "session-aaa", [
      frame(title("Idle one")),
      frame(turnStart(1, 1_700_000_001_000)),
      frame(turnEnd(1, 1_700_000_002_000)),
    ]);
    const release = hold(lock);
    try {
      const [listed] = await listOpenDshSessions({ DSH_HOME: home });
      expect(listed?.running).toBe(false);
      expect(listed?.updatedAt).toBe(1_700_000_002_000);
    } finally {
      release();
    }
  });

  it("keeps a subagent's session off the list, folded into its parent", async () => {
    const home = scratchDir("infinitary-dsh-sessions-");
    const { lock } = session(
      home,
      "--home-someone-code--",
      "bbb",
      "session-bbb",
      [frame(title("Subagent work"))],
      { origin: "subagent", parentSession: "session-aaa", delegationDepth: 1 },
    );
    const release = hold(lock);
    try {
      expect(await listOpenDshSessions({ DSH_HOME: home })).toEqual([]);
    } finally {
      release();
    }
  });

  it("follows a log as DSH appends frames to it", async () => {
    const home = scratchDir("infinitary-dsh-sessions-");
    const { lock, log } = session(home, "--home-someone-code--", "aaa", "session-aaa", [
      frame(title("First title")),
      frame(turnEnd(1, 1_700_000_002_000)),
    ]);
    const release = hold(lock);
    try {
      expect((await listOpenDshSessions({ DSH_HOME: home }))[0]).toMatchObject({
        running: false,
        title: "First title",
      });
      appendFileSync(log, frame(turnStart(2, 1_700_000_003_000)));
      expect((await listOpenDshSessions({ DSH_HOME: home }))[0]).toMatchObject({
        running: true,
        updatedAt: 1_700_000_003_000,
      });
    } finally {
      release();
    }
  });

  it("probes the lock without taking it from its holder", async () => {
    const home = scratchDir("infinitary-dsh-sessions-");
    const { lock } = session(home, "--home-someone-code--", "aaa", "session-aaa", []);
    expect(await sessionLockHeld(lock)).toBe(false);
    const release = hold(lock);
    try {
      expect(await sessionLockHeld(lock)).toBe(true);
    } finally {
      release();
    }
    expect(await sessionLockHeld(lock)).toBe(false);
  });

  it("reads a log with no complete frame as nothing yet", async () => {
    const home = scratchDir("infinitary-dsh-sessions-");
    const path = join(home, "torn.zstd");
    writeFileSync(path, Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00]));
    expect(await readSessionLog(path, 5)).toBeNull();
  });
});
