/**
 * The exact words a first mate's record rests on (INF-23141, part 2 of
 * INF-22659's approved plan; docs/delivery-rigor.md, "The override"): each
 * tool that records the captain's yes on one task - an override, its own
 * merging turned on, a close as done, a start - passes the words it relies
 * on; the host finds them in the message, reply or button it names, keeps
 * and shows those words alone, and otherwise changes nothing. Each case
 * drives the first mate's own tools over the real task record and cards.
 */

import { overridePasses } from "@shared/holds";
import { CREWMATE_TAB_VIA } from "@shared/provenance";
import { describe, expect, it } from "vitest";
import { fakeClockEachTest, setup, tick, toolsOf } from "../../../tests/helpers/firstmateHarness";
import { seedTask } from "../tasks/seedTask";
import { quotes } from "./captainQuote";

fakeClockEachTest();

const YES = "Merge the harbor build without waiting for the slow checks.";
const TYPED = `The new gauge looks great.\n${YES} I'm out until Monday.`;

type Harness = ReturnType<typeof setup>;

/** A first mate over a Harbor project with one idle task, and the two tools' calls. */
async function harbor() {
  const h = setup({ silent: true });
  const { repo } = await h.repos.setup({ kind: "init", name: "harbor" });
  h.repos.configure(repo.id, { autonomy: false });
  seedTask(h.tasks, {
    id: "t-release",
    title: "Release the harbor build",
    status: "idle",
    sessionFile: "/tmp/t-release.jsonl",
    repoId: repo.id,
  });
  const call = async (name: string, params: Record<string, unknown>): Promise<string> => {
    try {
      const result = await toolsOf(h.specs).get(name)?.execute(`quote-${name}`, params);
      return result?.content[0]?.text ?? "";
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  };
  const override = (value: Record<string, unknown>, ask_id?: string) =>
    call("update_task", {
      ...(ask_id ? { ask_id } : {}),
      task: "t-release",
      override: { holds: ["checks", "waits"], until: "task", ...value },
    });
  return { h, repo: repo.id, call, override };
}

/** A task's lines, but for the captain's own message, which its row shows whole as theirs. */
const lines = (h: Harness, task = "t-release") =>
  h.tasks
    .timeline(task)
    .map((event) => event.text ?? "")
    .filter((text) => text !== TYPED);
const standing = (h: Harness) => h.tasks.get("t-release")?.delivery?.override;

function card(h: Harness, title: string, label: string): string {
  return h.supervisor.cards.addFirstmateCard({
    id: `fm-${label.toLowerCase().replaceAll(" ", "-")}`,
    taskId: "t-release",
    title,
    body: "<p>The slow checks need another hour.</p>",
    actions: [
      { id: "go", label, default: true },
      { id: "wait", label: "Wait for them" },
    ],
  });
}

describe("the words an override keeps", () => {
  it("keeps and shows the quoted sentence alone, evened to one line", async () => {
    const { h, override } = await harbor();
    await h.agent.converse(TYPED);
    await override({ quote: "Merge the harbor build\n without waiting for the slow checks." });
    expect(standing(h)).toMatchObject({ words: YES, holds: ["checks", "waits"], until: "task" });
    expect(overridePasses(h.tasks.get("t-release")?.delivery, "checks")).toBe(true);
    expect(lines(h)).toContainEqual(expect.stringContaining(YES));
    expect(lines(h).join("\n")).not.toContain("gauge");
    expect(lines(h).join("\n")).not.toContain("Monday");
  });

  it.each([
    ["no quote", undefined, "Pass quote:"],
    ["a quote of spaces", "  ", "Pass quote:"],
    ["words the message does not hold", "Merge it now.", 'The quote "Merge it now." is not in'],
    ["the message's words in another order", "slow checks for the", "is not in"],
    ["a word cut short", "Merge the harbor buil", "is not in"],
    ["punctuation alone", ".", "is not in"],
  ])("refuses %s and saves nothing", async (_what, quote, why) => {
    const { h, override } = await harbor();
    await h.agent.converse(TYPED);
    const before = lines(h);
    const answer = await override(quote === undefined ? {} : { quote });
    expect(answer).toContain("Override refused: nothing was recorded.");
    expect(answer).toContain(why);
    expect(standing(h)).toBeUndefined();
    expect(lines(h)).toEqual(before);
  });

  it("tells the first mate that a question, a greeting or a remark about something else is no yes", async () => {
    const { h, override } = await harbor();
    await h.agent.converse(TYPED);
    expect(await override({})).toContain(
      "A question, a greeting, or a remark about something else is no yes: ask them on a card instead.",
    );
  });

  // The bounded check of the rule over every source: words of one source, cited at each source.
  it("keeps words only from the source it names, across every pair of sources", async () => {
    const REPLY = "Skip the slow checks this once.";
    const TAB = "Ship it before the tide turns.";
    const BUTTON = "Merge without them";
    const TITLE = "Do the slow checks hold the release";
    const cases: string[] = [];
    for (const at of ["turn", "reply", "click", "tab", "standing"] as const)
      for (const words of [YES, REPLY, BUTTON, TAB, TITLE, "The slow checks need another hour."]) {
        const { h, override } = await harbor();
        const replied = card(h, "Which build first?", "This one");
        h.supervisor.cardActions.replyToCard(replied, REPLY);
        const clicked = card(h, TITLE, BUTTON);
        h.supervisor.cardActions.act(clicked, "go");
        await h.supervisor.steer.steerFromCrewmateTab("t-release", TAB);
        await tick();
        await h.agent.converse(TYPED);
        const ask_id = h.tasks.capture.listAsks().find((ask) => ask.text === TYPED)?.id;
        if (at === "standing") await override({ quote: YES }, ask_id);
        const from = {
          turn: "turn",
          reply: replied,
          click: clicked,
          tab: CREWMATE_TAB_VIA,
          standing: "standing",
        }[at];
        const had = standing(h);
        const answer = await override(
          { quote: words, from, until: "task", holds: ["proof"] },
          ask_id,
        );
        const own = { turn: YES, reply: REPLY, click: BUTTON, tab: TAB, standing: YES }[at];
        if (words === own) {
          expect(standing(h), `${at}: ${words}: ${answer}`).toMatchObject({
            words,
            holds: ["proof"],
          });
          cases.push(at);
        } else {
          expect(answer, `${at}: ${words}`).toContain("nothing was recorded");
          expect(standing(h), `${at}: ${words}`).toEqual(had);
        }
      }
    expect(cases).toEqual(["turn", "reply", "click", "tab", "standing"]);
  });
});

describe("the other records that rest on the captain's words", () => {
  const merging = (h: Harness) => {
    const record = h.tasks.get("t-release");
    return record && h.tasks.policiesOf(record)?.autonomy.value;
  };

  it("turns a task's own merging on only with a quote, shows it on the task, and turns it off without one", async () => {
    const { h, call } = await harbor();
    await h.agent.converse(TYPED);
    const before = lines(h);
    for (const quote of [undefined, "Merge everything."]) {
      const answer = await call("update_task", {
        task: "t-release",
        autonomy: "on",
        ...(quote ? { quote } : {}),
      });
      expect(answer).toContain("Not updated:");
      expect(merging(h)).toBe(false);
      expect(lines(h)).toEqual(before);
    }
    await call("update_task", { task: "t-release", autonomy: "on", quote: YES });
    expect(merging(h)).toBe(true);
    expect(lines(h)).toContain(`How this task merges was set on your words: “${YES}”`);
    await call("update_task", { task: "t-release", autonomy: "off" });
    expect(merging(h)).toBe(false);
  });

  it("starts new work that merges itself only with a quote, and shows it on the task", async () => {
    const { h, repo, call } = await harbor();
    await h.agent.converse(TYPED);
    const spawn = (quote?: string) =>
      call("spawn_crewmate", {
        title: "Fix the harbor gauge",
        goal: "The gauge reads in meters.",
        user_words: TYPED,
        repo_id: repo,
        shape: { kind: "fix", autonomy_ask: true },
        ...(quote ? { quote } : {}),
      });
    const made = () => h.tasks.list().find((task) => task.title === "Fix the harbor gauge");
    expect(await spawn()).toContain("Nothing spawned:");
    expect(await spawn("Merge the gauge fix.")).toContain("Nothing spawned:");
    expect(made()).toBeUndefined();
    await spawn(YES);
    expect(lines(h, made()?.id)).toContain(`How this task merges was set on your words: “${YES}”`);
  });

  it("closes a task on the captain's words only with a quote, and keeps that alone", async () => {
    const { h, call } = await harbor();
    seedTask(h.tasks, {
      id: "t-part",
      title: "Check the gauge",
      status: "open",
      parentId: "t-release",
    });
    await h.agent.converse(TYPED);
    const close = (quote?: string) =>
      call("settle_task", {
        task_id: "t-release",
        mode: "done",
        why: "finished",
        evidence: "The build is out.",
        captain_words: "turn",
        closing_sentence: "The build is out, so I closed it.",
        ...(quote ? { quote } : {}),
      });
    for (const quote of [undefined, "Close it."]) {
      expect(await close(quote)).toContain("Not closed:");
      expect(h.tasks.get("t-release")?.status).toBe("active");
    }
    await close(YES);
    expect(h.tasks.get("t-release")?.status).toBe("done");
    expect(lines(h)).toContain(`This task was closed on your words: “${YES}”`);
    expect(lines(h).join("\n")).not.toContain("Monday");
  });
});

/**
 * The rule checked by machine: `quote` counts only when it is whole words
 * standing together, in order, in one message. The messages are every run
 * of up to four of these words, which hold each other's letters; the
 * expected answer is worked out on the words, never on the letters.
 */
describe("a quote is whole words of one message", () => {
  const WORDS = ["go", "ago", "don't", "don", "no"];
  const runs = (most: number): string[][] => {
    const all: string[][] = [];
    let last: string[][] = [[]];
    for (let length = 1; length <= most; length++) {
      last = last.flatMap((run) => WORDS.map((word) => [...run, word]));
      all.push(...last);
    }
    return all;
  };
  const holds = (message: readonly string[], quote: readonly string[]) =>
    message.some((_, at) => quote.every((word, i) => message[at + i] === word));

  it("takes every run of up to three words exactly when the message holds it", () => {
    const wrong: string[] = [];
    for (const message of runs(4))
      for (const quote of runs(3))
        for (const [between, end] of [
          [" ", ""],
          ["\n ", "."],
        ] as const)
          if (quotes(message.join(between) + end, quote.join(" ")) !== holds(message, quote))
            wrong.push(`${message.join(" ")} | ${quote.join(" ")}`);
    expect(wrong).toEqual([]);
  });

  it("takes a cut of the message's letters exactly when both ends fall between words", () => {
    const wrong: string[] = [];
    for (const message of runs(3)) {
      const text = message.join(" ");
      const whole = new Set(
        message.flatMap((_, from) =>
          message.slice(from).map((__, more) => message.slice(from, from + more + 1).join(" ")),
        ),
      );
      for (let from = 0; from < text.length; from++)
        for (let to = from + 1; to <= text.length; to++) {
          const cut = text.slice(from, to);
          if (cut.trim() && quotes(text, cut) !== whole.has(cut.trim()))
            wrong.push(`${text} | ${cut}`);
        }
    }
    expect(wrong).toEqual([]);
  });

  it("reads scripts written without spaces by their characters", () => {
    expect(quotes("先合并这个版本，不用等检查。", "不用等检查")).toBe(true);
    expect(quotes("先合并这个版本。", "合并那个版本")).toBe(false);
  });
});
