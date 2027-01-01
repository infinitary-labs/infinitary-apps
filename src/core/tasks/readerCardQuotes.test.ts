/**
 * Intent (INF-25547): a merge card's status line says the captain's standing
 * override in their words, and its Live validation section says their answers.
 * Where they pressed a button on a card an unsafe data reader's words reach,
 * every read that serves an agent the merge card marks the label, as
 * `readerServedWords.test.ts` asks of the same words outside a card. What the
 * captain typed reads as they typed it, and the saved card, which their
 * screens draw, keeps the words alone (docs/agents-reach.md, "An unsafe data
 * reader").
 */
import { readFileSync } from "node:fs";
import type { Card } from "@shared/cards";
import type { HoldOverride } from "@shared/holds";
import { unescapeHtml } from "@shared/i18n/said";
import { liveValidationSummary } from "@shared/liveValidationSummary";
import { expect, it, vi } from "vitest";
import { fakeCrewmate, fakeCrewTimersEachTest, setup } from "../../../tests/helpers/crewHarness";
import { head, scenario } from "../../../tests/helpers/keyboardCloseValidation";
import { broken, outsideMarks } from "../../../tests/helpers/readerReplyCards";
import { LABELS, SOURCES, WORDS_CARD } from "../../../tests/helpers/readerWordSources";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { liveValidationSection } from "../forge/recordSections";
import type { FirstmateAgentOptions } from "../orchestrator/firstmateAgent";
import { FirstmateContext } from "../orchestrator/firstmateContext";
import { openWorkHost, readOpenWork } from "../orchestrator/openWork";
import { holdsReaderData, withoutReaderMarks } from "../orchestrator/readerData";
import {
  servedNewestBody,
  servedNewestWords,
  servedResolutionForTask,
} from "../orchestrator/readerResolution";
import { sourceFacts } from "../orchestrator/workShape";
import { wordMatch } from "../storage/taskSearch";
import { agentTimeline } from "./agentTimeline";
import { keptYeses } from "./alreadyAllowed";
import { seedTask } from "./seedTask";
import { queryTasksAsync } from "./taskQuery";
import { TaskTimeline } from "./taskTimeline";

fakeCrewTimersEachTest();

const READER = { kind: "research", deliverable: "answer", unsafe_data_reader: true } as const;

function harbor() {
  const f = setup(fakeCrewmate());
  vi.mocked(f.workspace.branchHead).mockResolvedValue(head);
  seedTask(f.tasks, { id: "reader", title: "Read the issues", status: "idle", shape: READER });
  seedTask(f.tasks, { id: "meter", title: "Fix the meter", status: "idle" });
  return f;
}
type Harness = ReturnType<typeof harbor>;

/** What a merge card's body keeps of whose words it quotes: as this version saves it, or as an earlier one did, with nothing. */
const SAVED = [
  { body: "names the card", parent: undefined },
  { body: "names no card", parent: undefined },
  { body: "names no card", parent: "reader" },
] as const;

/**
 * A task's merge card, its status line and Live validation section drawn by
 * the code that draws them, with the captain's words in both: the override,
 * and two checks it and a kept yes answered.
 */
function mergeCard(
  { supervisor, tasks }: Harness,
  id: string,
  words: string,
  from: Pick<HoldOverride, "card" | "direction">,
  saved: { body: (typeof SAVED)[number]["body"]; parent: string | undefined },
): Card {
  const { parent } = saved;
  const { card } = from;
  seedTask(tasks, {
    id,
    title: "Release the harbor build",
    status: "idle",
    branch: `inf/${id}`,
    ...(parent ? { parentId: parent } : {}),
  });
  seedDelivery(tasks, id, {
    headSha: head,
    override: { words, holds: ["checks"], until: "task", at: 1, ...from },
    ...(card ? { captainAllowances: [{ words, covers: "The gauge", card, at: 1 }] } : {}),
  });
  const record = tasks.get(id);
  if (!record) throw new Error(`no task ${id}`);
  const directed = from.direction && {
    ...from.direction,
    text: words,
    origin: "captain-turn",
    updatedAt: 1,
    confirmed: { at: 1 },
  };
  const directions = { standing: () => (directed ? [directed] : []) } as never;
  const yeses = directed ? [`d:${directed.id}`] : ["standing", ...(card ? [card] : [])];
  const scenarios = yeses.map((_, n) => ({
    ...scenario,
    id: `check-${n}`,
    resources: "The harbor gauge",
    cost: "One reading",
  }));
  tasks.delivery.recordLiveValidation(
    id,
    { kind: "plan", previousRevision: 0, reason: "The release needs each check.", scenarios },
    { head },
  );
  for (const [n, allowance] of yeses.entries()) {
    const request = { kind: "check", id: `ask-${n}`, head, scenario: `check-${n}`, allowance };
    tasks.delivery.recordLiveValidation(id, { kind: "request", request } as never, {
      head,
      allowances: keptYeses(tasks, record, head, directions),
    });
  }
  const summary = liveValidationSummary(tasks.get(id)?.delivery?.liveValidation, head, false);
  if (!summary) throw new Error(`no validation on ${id}`);
  const drawn = `<p>Ready.</p>${liveValidationSection(summary).card}${supervisor.settleFacts.strip(id)}`;
  const body =
    saved.body === "names the card"
      ? drawn
      : drawn
          .replace(/ data-words-card="[^"]*"/, "")
          .replace(/<template data-quoted-words="[^"]*"><\/template>/, "");
  return {
    ...WORDS_CARD,
    id: `card-${id}-merge`,
    taskId: id,
    title: "Merge the harbor build",
    body,
    actions: [
      { id: "care", label: "Review carefully", care: "reviewed" },
      { id: "wait", label: "Not now" },
    ],
  };
}

/** A merge card as every agent that reads one is served it, by where it reads it. */
async function reads(f: Harness, card: Card, words: string) {
  const { supervisor, tasks, cardStore, db } = f;
  const { cards } = supervisor;
  const id = card.taskId ?? "";
  const record = tasks.get(id);
  if (!record) throw new Error(`no task ${id}`);
  const work = openWorkHost(tasks, supervisor);
  const read = async (markup: boolean) =>
    (await readOpenWork(work, { card: card.id, ...(markup ? { markup } : {}) })).text;
  const found = async (source: "card" | "closing") => {
    const ranked = { id, key: record.key, createdAt: 1, held: 1, score: 1, source, ref: card.id };
    const match = wordMatch(db, ranked, `"${words.replaceAll('"', " ")}"`);
    const { rows } = await queryTasksAsync(
      tasks,
      { text: words },
      undefined,
      undefined,
      undefined,
      {
        select: async () => ({ ids: [id], total: 1, matches: match ? { [id]: match } : {} }),
      },
    );
    return rows[0]?.match?.snippet;
  };
  cards.put(card);
  const up = cards.shown(card.id);
  if (!up) throw new Error(`${card.id} is not up`);
  // A context line shows a body's first words only, so its card opens on the status line.
  const opensOnIt = { ...up, body: card.body.slice(card.body.indexOf('<div class="inf-facts"')) };
  const [row] = new FirstmateContext(
    { tasks, supervisor } as unknown as FirstmateAgentOptions,
    () => 1,
  )["openCardRows"]([opensOnIt], false);
  const open = {
    "its body by key": servedNewestBody(cards, id),
    "its words by key": servedNewestWords(cards, id),
    "the open card": await read(false),
    "the open card's markup": await read(true),
    "a search": await found("card"),
    "a line of the first mate's context": JSON.stringify(row?.value),
  };
  cards.resolve(up, "care", "care");
  const closing = servedResolutionForTask(cards, id);
  const timeline = new TaskTimeline({ tasks, cards: cardStore });
  const facts = supervisor["reviews"]["captainCardFacts"](record);
  const closed = {
    "the closed card": await read(false),
    "the closed card's markup": await read(true),
    "its resolution": closing?.card.body,
    "the offer it closed on": closing?.offer?.body,
    "its timeline": agentTimeline(tasks, record, timeline)
      .flatMap(({ record: from }) =>
        from?.source === "card-observation" && from.observation.kind === "offer"
          ? [from.observation.payload.body]
          : [],
      )
      .join("\n"),
    "a builder's brief": sourceFacts(f, cards, record).card,
    "its reviewer's copy": facts?.file && readFileSync(facts.file, "utf8"),
  };
  cardStore.upsert({ ...up, body: "<p>Merged.</p>" });
  return { ...open, ...closed, "a search of its close": await found("closing") };
}

/** A served text as its reader takes it: markup's and JSON's escapes read through. */
const plain = (text: string) => unescapeHtml(text).replace(/\\+"/g, '"');

/** Each three words in a row of a label, as it was given and as the marks break a mark it forges. */
const pieces = (label: string) =>
  [label, broken(label)].map((form) => {
    const words = form.split(" ");
    return words.slice(2).map((_, n) => words.slice(n, n + 3).join(" "));
  });

it("leaves no word of a reader's button outside its marks wherever an agent reads a merge card", async () => {
  const f = harbor();
  const wrong: string[] = [];
  let read = 0;
  for (const [s, { whose, card: from, named, marked: reader }] of SOURCES.entries()) {
    if (from) f.cardStore.upsert({ ...WORDS_CARD, ...from });
    for (const [w, words] of LABELS.entries())
      for (const [v, saved] of SAVED.entries()) {
        const on = from?.id ?? named;
        const given = on === undefined ? {} : { card: on };
        const card = mergeCard(f, `case-${s}-${w}-${v}`, words, given, saved);
        const marked =
          saved.body === "names the card"
            ? reader
            : saved.parent === "reader" && words.includes(', on the card "');
        const faults = (place: string, text: string | undefined) => {
          const shown = plain(text ?? "");
          const outside = outsideMarks(shown);
          const [asGiven = [], brokenUp = []] = pieces(words);
          return [
            [asGiven, brokenUp].some((form) => form.every((piece) => shown.includes(piece)))
              ? ""
              : "leaves words out",
            holdsReaderData(shown) === marked ? "" : marked ? "marks nothing" : "marks them",
            marked && [...asGiven, ...brokenUp].some((piece) => outside.includes(piece))
              ? "shows words unmarked"
              : "",
          ].flatMap((fault) =>
            fault ? [`${place} ${fault}, from ${whose}, ${saved.body}: ${words}`] : [],
          );
        };
        for (const [place, text] of Object.entries(await reads(f, card, words))) {
          read++;
          wrong.push(...faults(place, text));
        }
        // With the marks out, a marked body is the saved one with a forged mark broken; any other reads as saved.
        const served = f.supervisor.cards.threads.servedCardBody(card);
        const same = marked
          ? withoutReaderMarks(served) === broken(card.body)
          : served === card.body;
        if (!same) wrong.push(`the body changes by more than its marks, from ${whose}: ${words}`);
      }
  }
  expect(wrong.slice(0, 20)).toEqual([]);
  expect(read).toBe(SOURCES.length * LABELS.length * SAVED.length * 14);
});

it("reads a standing direction's words as written on a reader's own part", () => {
  const f = harbor();
  const saved = { body: "names the card", parent: "reader" } as const;
  for (const [w, words] of LABELS.entries()) {
    const from = { direction: { id: "direction-1", revision: 1 } };
    const card = mergeCard(f, `directed-${w}`, words, from, saved);
    expect(f.supervisor.cards.threads.servedCardBody(card)).toBe(card.body);
  }
});
