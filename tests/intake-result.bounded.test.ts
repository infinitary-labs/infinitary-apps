/**
 * When GitHub tells a reporter what the crew's test found (docs/outside-intake.md, "Told on GitHub"),
 * over every order of events on one issue up to a bound, run through the real script.
 *
 * The rule, from the approved plan's words ("a second start for the same result posts nothing"; left to
 * the crew: "one that changes an earlier answer, one on an issue with a newer outside comment"): a start
 * posts its result exactly when the crew's reply is the newest word on the issue and it has no earlier
 * answer, a question its reporter has answered since not counted; so the same result is never posted twice in a row, whether a post's answer was lost or its label
 * refused, and a run passes only when its reply and label are both on the issue.
 */

import { describe, expect, it } from "vitest";
import type { Outcome } from "../scripts/intake/draft-check.mjs";
import { tellResult } from "../scripts/intake/tell-result.mjs";
import {
  body,
  FILED,
  fakeGitHub,
  type Issue,
  MINUTE,
  project,
  untouched,
} from "./helpers/intakeGitHub";

const START = {
  welcome: { outcome: "reproduced-not-taken", versions: "main" },
  take: { outcome: "reproduced-taken", versions: "main" },
  ask: { outcome: "not-reproduced", versions: "main", steps: "Open the task list" },
} satisfies Record<string, { outcome: Outcome; versions: string; steps?: string }>;
type Start = keyof typeof START;
const LABEL = { welcome: "pr-welcome", take: "accepted", ask: "waiting on author" } as const;

/** What someone does, or a start with how GitHub serves its writes: `lost` lands the post and says it failed, `bare` refuses every label. */
type Event = "author" | "crew" | "crew answers" | `${Start}${"" | " lost" | " bare"}`;
const STARTS = Object.keys(START) as Start[];
const EVENTS: Event[] = [
  "author",
  "crew",
  "crew answers",
  ...STARTS,
  ...STARTS.flatMap((start) => [`${start} lost`, `${start} bare`] as const),
];
/** The rule's own record of the issue, kept apart from the script's. */
type Known = {
  last: "author" | "crew" | null;
  result: Start | null;
  asked: boolean;
  settled: boolean;
  labeled: boolean;
};

async function play(order: readonly Event[]) {
  let now = FILED;
  let how = "";
  const issue: Issue = untouched();
  const known: Known = { last: null, result: null, asked: false, settled: false, labeled: false };
  const api = fakeGitHub(issue, {
    now: () => now,
    before: async (write) => {
      if (how === "bare" && write !== "comment")
        throw Object.assign(new Error("no"), { status: 502 });
    },
  });
  const post = api.github.rest.issues.createComment;
  api.github.rest.issues.createComment = async (input) => {
    await post(input);
    if (how === "lost") throw Object.assign(new Error("timeout"), { status: 504 });
  };
  const say = (login: string, words: string) =>
    issue.comments.push({ login, type: "User", body: words, at: now });
  const wrong: string[] = [];
  for (const event of order) {
    now += MINUTE;
    if (event === "author") {
      say("octo-reporter", "More of it.");
      // whose-turn.yml puts an issue its author answered back in triage.
      if (issue.labels.delete("waiting on author")) issue.labels.add("needs triage");
      Object.assign(known, { last: "author", result: null, asked: false });
      continue;
    }
    if (event === "crew" || event === "crew answers") {
      say("maintainer-1", body("Noted.", event === "crew" ? undefined : "answered"));
      Object.assign(known, { last: "crew", result: null });
      if (event === "crew answers") known.settled = true;
      continue;
    }
    const [start, served = ""] = event.split(" ") as [Start, string?];
    how = served;
    const before = issue.comments.length;
    const { told } = await tellResult({
      github: api.github,
      gh: api.gh,
      ...project,
      inputs: { issue: "412", ...START[start] },
      starters: ["maintainer-1"],
      canWrite: async (login) => login === "maintainer-1",
      mainSetting: async () => true,
      pause: async () => {},
    });
    const posted = issue.comments.length - before;
    const owed = known.last === "crew" && !known.settled && !known.asked;
    if (posted !== (owed ? 1 : 0)) wrong.push(`${event} posted ${posted}`);
    if (owed) {
      known.result = start;
      known.labeled = how === "";
      if (start === "ask") known.asked = true;
      else known.settled = true;
    } else if (known.result === start && how !== "bare") known.labeled = true;
    const there = known.result === start && known.labeled && !(owed && how === "lost");
    if (told !== there) wrong.push(`${event} ${told ? "passed" : "failed"}`);
    if (told && !issue.labels.has(LABEL[start])) wrong.push(`${event} passed without its label`);
  }
  return wrong;
}

/** Every order of `length` events. */
function* orders(length: number): Generator<Event[]> {
  if (length === 0) yield [];
  else for (const rest of orders(length - 1)) for (const event of EVENTS) yield [...rest, event];
}

describe("telling a result, over every order of events", () => {
  it.each([
    ["from a new issue, 3 events", [] as Event[], 3, 12 ** 3],
    ["after the crew's first reply, 4 more events", ["crew"] as Event[], 4, 12 ** 4],
  ] as const)(
    "posts each result once, and only where it is owed: %s",
    async (_name, first, more, count) => {
      const broken: string[] = [];
      let played = 0;
      for (const rest of orders(more)) {
        const wrong = await play([...first, ...rest]);
        if (wrong.length) broken.push(`${[...first, ...rest].join(", ")}: ${wrong.join("; ")}`);
        played++;
      }
      expect(broken.slice(0, 5)).toEqual([]);
      expect(played).toBe(count);
    },
  );
});
