import { RESOURCE_READ_TIMEOUT_MS } from "@shared/resourceReadTimeout";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loopbackCaller } from "./loopbackCaller";
import type { ProcessReading } from "./processResources";

const asked = vi.hoisted(
  () =>
    [] as {
      file: string;
      args: readonly string[];
      options: { timeout?: number; env?: NodeJS.ProcessEnv };
    }[],
);
const ss = vi.hoisted(() => ({ error: null as Error | null, out: "" }));
const scanned = vi.hoisted(() => [] as number[]);
const table = vi.hoisted(() => ({ text: "" }));
const rows = vi.hoisted(() => ({ list: [] as ProcessReading[] }));

vi.mock("../hostEnv", () => ({
  hostEnv: (extra: NodeJS.ProcessEnv = {}) => ({ ...extra, PATH: "/usr/bin" }),
}));
vi.mock("node:child_process", async (load) => ({
  ...(await load<typeof import("node:child_process")>()),
  execFile: (
    file: string,
    args: readonly string[],
    options: { timeout?: number },
    done: (error: Error | null, stdout: string, stderr: string) => void,
  ) => {
    asked.push({ file, args, options });
    setImmediate(() => done(ss.error, ss.out, ""));
  },
}));
vi.mock("node:fs/promises", async (load) => ({
  ...(await load<typeof import("node:fs/promises")>()),
  readFile: async (path: string) => {
    if (path !== "/proc/net/tcp") throw new Error(`unexpected read of ${path}`);
    return table.text;
  },
}));
vi.mock("../platform", async (load) => ({
  ...(await load<typeof import("../platform")>()),
  hostPlatform: () => "linux",
}));
vi.mock("./openFiles", () => ({
  readLsof: async () => null,
  procPids: async () => [11, 12, 13],
  procOpenFiles: async (pid: number) => {
    scanned.push(pid);
    return pid === 12 ? ["socket:[77]"] : [];
  },
}));
vi.mock("./processResources", async (load) => ({
  ...(await load<typeof import("./processResources")>()),
  readProcesses: async () => rows.list,
}));

const ENDS = { clientPort: 48794, serverPort: 33957 };
const port = (value: number) => value.toString(16).toUpperCase().padStart(4, "0");
const tableRow = `   0: 0100007F:${port(ENDS.clientPort)} 0100007F:${port(ENDS.serverPort)} 01 00000000:00000000 02 00000000 1000 0 77 1 00000000 100 0 0 10 0\n`;
const processRow = (pid: number, parent: number): ProcessReading => ({
  pid,
  parent,
  group: pid,
  started: `birth of ${pid}`,
  residentBytes: 0,
});

beforeEach(() => {
  asked.length = 0;
  scanned.length = 0;
  ss.error = null;
  ss.out = "";
  table.text = `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n${tableRow}`;
  rows.list = [
    processRow(1, 0),
    processRow(12, 1),
    processRow(500, 1),
    processRow(501, 500),
    processRow(502, 500),
  ];
});

describe("the Linux caller check", () => {
  it("asks ss once and reads no process when ss names the caller", async () => {
    ss.out = `0 0 127.0.0.1:48794 127.0.0.1:33957 users:(("curl",pid=501,fd=5))\n`;
    expect(await loopbackCaller(ENDS, { appPid: 900 })).toEqual({ status: "checked", crew: false });
    expect(scanned).toEqual([]);
    expect(asked).toEqual([
      {
        file: "/usr/bin/ss",
        args: [
          "-4Htnp",
          "state",
          "established",
          "src",
          "127.0.0.1:48794",
          "dst",
          "127.0.0.1:33957",
        ],
        options: { timeout: RESOURCE_READ_TIMEOUT_MS, env: { LC_ALL: "C", PATH: "/usr/bin" } },
      },
    ]);
  });

  it("names the crew's caller that ss lists beside another program", async () => {
    ss.out = `0 0 127.0.0.1:48794 127.0.0.1:33957 users:(("curl",pid=501,fd=5),("bash",pid=502,fd=3),("bash",pid=502,fd=4))\n`;
    expect(await loopbackCaller(ENDS, { appPid: 500 })).toEqual({ status: "checked", crew: true });
    expect(scanned).toEqual([]);
  });

  it("still sees the caller's number inside a made-up program name", async () => {
    ss.out = `0 0 127.0.0.1:48794 127.0.0.1:33957 users:(("x",pid=1,fd=1",pid=501,fd=5)\n`;
    expect(await loopbackCaller(ENDS, { appPid: 500 })).toEqual({ status: "checked", crew: true });
  });

  type Outcome = { error?: Error; out?: string };
  const outcomes: Record<string, Outcome> = {
    "ss is missing": {
      error: Object.assign(new Error("spawn /usr/bin/ss ENOENT"), { code: "ENOENT" }),
    },
    "ss is stopped at its time limit": {
      error: Object.assign(new Error("killed"), { killed: true }),
      out: `0 0 127.0.0.1:48794 127.0.0.1:33957 users:(("curl",pid=501,fd=5))\n`,
    },
    "ss names no program": { out: "0 0 127.0.0.1:48794 127.0.0.1:33957\n" },
    "ss finds no connection": { out: "" },
  };
  for (const [why, outcome] of Object.entries(outcomes)) {
    it(`${why}: the official scan answers`, async () => {
      ss.error = outcome.error ?? null;
      ss.out = outcome.out ?? "";
      expect(await loopbackCaller(ENDS, { appPid: 500 })).toEqual({
        status: "checked",
        crew: false,
      });
      expect(scanned).toEqual([11, 12, 13]);
      expect(asked).toHaveLength(1);
    });
  }
});
