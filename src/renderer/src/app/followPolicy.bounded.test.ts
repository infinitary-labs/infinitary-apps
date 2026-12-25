import { type ManagedPolicy, NO_POLICY } from "@shared/managedPolicy";
import { afterEach, expect, it, vi } from "vitest";
import { windowReads } from "../plugins/reads/oneTime";
import { followPolicy } from "./followPolicy";

afterEach(() => vi.unstubAllGlobals());

/** The policy as the home holds it after its nth change, told apart by its one source. */
const policyNo = (change: number): ManagedPolicy => ({
  sources: [
    {
      kind: "file",
      location: `/Library/Application Support/Infinitary/managed-policy.d/${change}.json`,
      state: "read",
      values: { disableBrowser: true },
      unknownKeys: [],
      unknownValues: [],
    },
  ],
  effective: { ...NO_POLICY, disableBrowser: true },
});

/** What happens between the home and the window: a change told or missed, a return, and what becomes of a read out. */
const EVENTS = [
  "pushed change",
  "missed change",
  "link back",
  "oldest read answers",
  "newest read answers",
  "oldest read fails",
] as const;
type Event = (typeof EVENTS)[number];

function* sequences(length: number): Generator<Event[]> {
  if (length === 0) yield [];
  else
    for (const before of sequences(length - 1))
      for (const event of EVENTS) yield [...before, event];
}

const LONGEST = 5;

// INF-17793; docs/connection.md, "Pacing and liveness", and docs/view.md, "A drop".
it("never goes back to an older policy, and holds the newest once a return's read answers", async () => {
  let cases = 0;
  for (let length = 0; length <= LONGEST; length += 1)
    for (const events of sequences(length)) {
      cases += 1;
      let change = 0;
      let push: (policy: ManagedPolicy) => void = () => {};
      type Out = { change: number; answer: (policy: ManagedPolicy) => void; fail: () => void };
      const out: Out[] = [];
      vi.stubGlobal("window", {
        infinitary: {
          policy: {
            get: () =>
              new Promise<ManagedPolicy>((answer, fail) =>
                out.push({ change, answer, fail: () => fail(new Error("out of reach")) }),
              ),
            onChange: (listener: typeof push) => {
              push = listener;
              return () => {};
            },
          },
        },
      });
      const heard: number[] = [];
      let unread = 0;
      const stop = followPolicy(
        (policy) => heard.push(Number(/(\d+)\.json$/.exec(policy.sources[0]?.location ?? "")?.[1])),
        () => {
          unread += 1;
          expect(heard, events.join(", ")).toEqual([]);
        },
      );
      const settle = async () => {
        for (let turn = 0; turn < 4; turn += 1) await Promise.resolve();
      };
      for (const event of events) {
        if (event === "pushed change") push(policyNo(++change));
        else if (event === "missed change") change += 1;
        else if (event === "link back") void windowReads.welcome(true);
        else if (event === "oldest read fails") out.shift()?.fail();
        else {
          const read = event === "oldest read answers" ? out.shift() : out.pop();
          read?.answer(policyNo(read.change));
        }
        await settle();
      }
      void windowReads.welcome(true);
      const last = out.pop();
      last?.answer(policyNo(last.change));
      await settle();
      for (const read of out) read.answer(policyNo(read.change));
      await settle();
      stop();
      expect(heard, events.join(", ")).toEqual([...heard].sort((one, next) => one - next));
      expect(heard.at(-1), events.join(", ")).toBe(change);
      expect(unread, events.join(", ")).toBeLessThanOrEqual(
        events.filter((event) => event === "oldest read fails").length,
      );
    }
  // 6 events, every sequence of up to 5 of them.
  expect(cases).toBe(9_331);
});
