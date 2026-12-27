import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ANSWER_WAIT_MS } from "./captureWatch";
import { QuestionWatch } from "./questionWatch";

/**
 * The rule (the any-window plan's Mac privacy control, kept by INF-18541's
 * approved plan): a stop reaches only the program that raised the question,
 * for the same task, while macOS has no answer yet. A bounded check on the
 * real watch: every mix of the seven ways a press can come too late or name
 * the wrong thing, each before the press and between it and the kill.
 */
const lines = readFileSync(
  join(__dirname, "../../../tests/fixtures/privacy-log/whole-disk-search.ndjson"),
  "utf8",
)
  .split("\n")
  .filter((line) => line.includes("msgID=4855.321,"));
const CREWMATE = 35236;
const ENDS = ["open", "answered", "unheard", "program ended"] as const;
const settled = () => vi.advanceTimersByTimeAsync(ANSWER_WAIT_MS);
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it("stops only a live, unanswered request belonging to this task and process", async () => {
  let reached = 0;
  for (const changed of [false, true])
    for (const moved of [false, true])
      for (const closed of ENDS)
        for (const during of [false, true])
          for (const stale of [false, true])
            for (const other of [false, true]) {
              const stopped: number[] = [];
              let task = "search";
              let started = "Sat Oct 24 12:53:00 2026";
              let running = true;
              const watch = new QuestionWatch({
                self: 58701,
                ownBundle: undefined,
                taskOf: async () => task,
                startedAt: async () => (running ? started : undefined),
                running: () => running,
                held: async () => undefined,
                end: (pid) => stopped.push(pid),
              });
              for (const line of lines) if (!line.includes("AUTHREQ_RESULT")) watch.heard(line);
              await settled();
              const token = watch.reading()[0]?.id;
              if (!token) throw new Error("No question on the task");
              const close = () => {
                if (closed === "answered")
                  for (const line of lines) if (line.includes("AUTHREQ_RESULT")) watch.heard(line);
                if (closed === "unheard") watch.unheard();
                if (closed === "program ended") running = false;
              };
              if (moved) task = "different";
              if (changed) started = "Sun Oct 25 12:53:00 2026";
              if (!during) close();
              const command = watch.stopCommand(
                other ? "different" : "search",
                stale ? "9b2f6c1e-5f0f-4d0a-9d5e-0c1b7a3d2e4f" : token,
              );
              // The program's end is macOS's to tell: one that ends after the look is not seen here.
              if (during && closed !== "program ended") close();
              const open = closed === "open" || (closed === "program ended" && during);
              const expected = !changed && !moved && open && !stale && !other;
              const at = JSON.stringify({ changed, moved, closed, during, stale, other });
              expect(await command, at).toBe(expected);
              expect(stopped, at).toEqual(expected ? [CREWMATE] : []);
              if (expected) {
                reached += 1;
                expect(await watch.stopCommand("search", token)).toBe(false);
                expect(stopped).toEqual([CREWMATE]);
              }
              watch.stop();
            }
  expect(reached).toBe(3);
});

it("never ends Infinitary itself, whose own read macOS may hold", async () => {
  const self = CREWMATE;
  const stopped: number[] = [];
  const watch = new QuestionWatch({
    self,
    ownBundle: undefined,
    taskOf: async () => "search",
    startedAt: async () => "Sat Oct 24 12:53:00 2026",
    running: () => true,
    held: async () => undefined,
    end: (pid) => stopped.push(pid),
  });
  // macOS names nobody as responsible for a program that reached the data for itself.
  for (const line of lines)
    if (!line.includes("AUTHREQ_RESULT"))
      watch.heard(line.replace(/responsible=\{TCCDProcess: [^}]*\}, /, ""));
  await settled();
  const [wait] = watch.reading();
  expect(wait).toMatchObject({ question: "app-data", state: "waiting" });
  expect(wait?.taskId).toBeUndefined();
  expect(await watch.stopCommand("search", wait!.id)).toBe(false);
  expect(stopped).toEqual([]);
  watch.stop();
});
