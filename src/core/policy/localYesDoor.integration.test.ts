import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LOCAL_YES_DOOR_FILE } from "@shared/localYes";
import { afterEach, describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { createLocalYes } from "./localYes";
import {
  askDoor,
  LOCAL_YES_CREW_REFUSED,
  LOCAL_YES_KEY_HEADER,
  LocalYesDoorServer,
} from "./localYesDoor";

/**
 * INF-10846's approved plan: only the person at a computer answers its yes,
 * never the crew. The door reads, from the system's own process table, which
 * program holds the other end of each request, and refuses one the running
 * process started, as the crew's programs are started. This test's own
 * process stands for that running process: a program it starts is the
 * crew's, while the test process itself, which nothing here started, stands
 * for the person's window or terminal. The door, the socket and the reading
 * are real (lsof on a Mac, /proc on Linux).
 */

const doors: LocalYesDoorServer[] = [];
afterEach(() => {
  for (const door of doors.splice(0)) door.close();
});

/** Sends the door one request from a program this process starts, as a crewmate's shell would. */
function fromChild(folder: string, body: unknown): Promise<unknown> {
  const door = JSON.parse(readFileSync(join(folder, LOCAL_YES_DOOR_FILE), "utf8"));
  const script = `fetch("http://127.0.0.1:${door.port}/", { method: "POST", headers: { "${LOCAL_YES_KEY_HEADER}": "${door.key}" }, body: ${JSON.stringify(JSON.stringify(body))} }).then((r) => r.text()).then((t) => process.stdout.write(t))`;
  return new Promise((resolve, reject) =>
    execFile(process.execPath, ["-e", script], (error, stdout) =>
      error ? reject(error) : resolve(JSON.parse(stdout)),
    ),
  );
}

describe("the door to the yes at this computer", () => {
  it("refuses a program the running process started and takes one it did not", async () => {
    const folder = scratchDir("infinitary-local-yes-door-");
    const yes = createLocalYes({ folder, required: () => true, computer: () => "Build Mac" });
    const door = new LocalYesDoorServer({ folder, yes });
    await door.open();
    doors.push(door);
    yes.gate({ deviceId: "home-key", device: "Office Mac", kind: "session" });
    const ask = yes.state().asks[0];

    expect(await fromChild(folder, { verb: "answer", ask: ask?.id, answer: "allow" })).toEqual({
      ok: false,
      refused: LOCAL_YES_CREW_REFUSED,
    });
    expect(await fromChild(folder, { verb: "end" })).toEqual({
      ok: false,
      refused: LOCAL_YES_CREW_REFUSED,
    });
    expect(yes.holds("home-key")).toBe(false);
    expect(yes.state().asks).toHaveLength(1);

    expect(await askDoor(folder, { verb: "answer", ask: ask?.id, answer: "allow" })).toMatchObject({
      ok: true,
      answered: 1,
    });
    expect(yes.holds("home-key")).toBe(true);
  });
});
