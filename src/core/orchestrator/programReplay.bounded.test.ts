/**
 * Formal verification (bounded check), for the fault outside report #3190
 * describes. The rule (docs/programs.md, "The journal and replay"): when a
 * program runs again after a quit, a part still open closes only if its last
 * report answered the program's call, nothing held the part when the running
 * app sorted that report or holds it now, and nothing reached the part that
 * the report does not answer. Any other part stays open.
 *
 * Every way below a part can answer, every set of what its report can
 * declare, everything that can hold the part and everything that can come
 * after its report, each combination its own part on the real record, card
 * stack, lane and report sort. Each is read three ways: a report the app quit
 * before sorting, one the running app sorted, and one it sorted whose hold
 * went before the quit. The running app's own sort must choose the same, and
 * what it held stays held. The program's process is stood in for, since it
 * chooses nothing here.
 */
import { expect, it, vi } from "vitest";
import { fakeCrewmate, fakeCrewTimersEachTest, setup } from "../../../tests/helpers/crewHarness";
import { seedTask } from "../tasks/seedTask";
import type { TaskRuntime } from "./crewRuntime";

fakeCrewTimersEachTest();

type Harness = ReturnType<typeof setup>;

const ANSWERS = ["a result it was asked for", "no result it was asked for", "plain words"] as const;
// The last two matter only to a Stop hook, so only its cases take them.
const DECLARED = ["request", "wait", "checkBack", "finished", "workWait", "finishes"] as const;
type Declared = (typeof DECLARED)[number];
const EVERY_DECLARED = Array.from({ length: 2 ** DECLARED.length }, (_, set) =>
  DECLARED.filter((_kind, at) => set & (1 << at)),
);

type Hold = {
  put: (h: Harness, id: string) => void;
  /** How it goes with no turn of the part's own; a stop ends only with a Start, which is one. */
  goes?: (h: Harness, id: string) => void;
};

const withdrawn = (h: Harness, id: string) =>
  void h.supervisor.cards.close(`${id}-ask`, { kind: "crewmate", taskId: id });

/** Whether the person's Stop hook is on, which ran only on a report that `finishes`. */
let stopHook = false;
const STOP_HOOK = {
  ...{ id: "tests-pass", name: "npm test", event: "Stop" as const, matcher: "" },
  ...{ timeout: 60, parts: ["npm test"], files: [] },
};

const HOOK = "a Stop hook on for its report";
const BLOCKER = { observation: "npm test fails.", cheapestWay: "Read the failing test." };

/** What holds a part, each put in place and taken away as the app does. */
const HOLDS: Record<string, Hold> = {
  nothing: { put: () => {} },
  "its question on the stack": {
    put: (h, id) => h.supervisor.cards.put(questionOn(id)),
    goes: withdrawn,
  },
  "its question put off": {
    put: (h, id) => {
      const card = questionOn(id);
      h.supervisor.cards.put(card);
      h.supervisor.cards.resolve(card, "later", "later", undefined, "captain", undefined, () =>
        h.supervisor.cards.putOffs.keep(card, "later", { kind: "word" }),
      );
    },
    goes: (h, id) => {
      h.supervisor.cards.putOffs.raiseForTask(id);
      withdrawn(h, id);
    },
  },
  [HOOK]: {
    put: () => {
      stopHook = true;
    },
    goes: () => {
      stopHook = false;
    },
  },
  "a stop": {
    put: (h, id) => {
      h.tasks.starts.setQueued(id, "unqueue-task", { actor: "crewmate" });
    },
  },
  "work nobody started": {
    put: (h, id) => {
      seedTask(h.tasks, {
        id: `${id}w`,
        title: "Pick the limit",
        status: "queued",
        startPolicy: "on-request",
      });
      h.tasks.graph.link(`${id}w`, id, "blocks", "firstmate");
    },
    goes: (h, id) =>
      void h.tasks.starts.dispatch(`${id}w`, {
        workspace: { repoDir: "", worktreeDir: "", branch: "" },
        accountId: null,
        assignee: "crewmate",
      }),
  },
};

/** What reaches the part beside its report, and whether it can move the part. */
const AFTER: Record<
  string,
  { moves: boolean; early?: true; come: (h: Harness, id: string) => void }
> = {
  nothing: { moves: false, come: () => {} },
  "a notice that starts no turn": {
    moves: false,
    come: (h, id) =>
      void h.inbox.enqueue(id, {
        facts: { kind: "away-copy-kept", computer: "Studio", here: true },
      }),
  },
  "a message on its lane": {
    moves: true,
    come: (h, id) => void h.inbox.enqueue(id, "The limit is 4 KiB; carry on."),
  },
  "a message queued while its reporting turn still ran": {
    moves: true,
    early: true,
    come: (h, id) => void h.inbox.enqueue(id, "The limit is 4 KiB; carry on."),
  },
  "a message a turn on another computer still works on": {
    moves: true,
    early: true,
    come: (h, id) => h.inbox.markDelivered([h.inbox.enqueue(id, "The limit is 4 KiB; carry on.")]),
  },
  "a turn a message started": {
    moves: true,
    come: (h, id) =>
      void h.tasks.turns.recordSteer(id, {
        actor: "firstmate",
        text: "The limit is 4 KiB; carry on.",
      } as never),
  },
  "a stopped turn": {
    moves: true,
    come: (h, id) =>
      void h.tasks.turns.recordInterrupt(id, {
        actor: "captain",
        mode: "interrupt",
        effect: "aborted-turn",
      } as never),
  },
  "a turn its provider failed": {
    moves: true,
    come: (h, id) => h.tasks.turns.recordTurnFailure(id, "overloaded"),
  },
};

const questionOn = (taskId: string) => ({
  id: `${taskId}-ask`,
  taskId,
  author: "crewmate" as const,
  priority: 50,
  title: "Which limit?",
  meta: "",
  body: "<p>Choose one.</p>",
  actions: [
    { id: "four", label: "4 KiB", default: true },
    { id: "eight", label: "8 KiB" },
  ],
  status: "ready" as const,
  createdAt: Date.now(),
});

const SORTED = ["never sorted", "sorted", "sorted, then its hold went"] as const;

const EVERY_ANSWER_AND_HOLD = ANSWERS.flatMap((answer) =>
  Object.keys(HOLDS).map((hold) => [answer, hold] as const),
);

it.each(EVERY_ANSWER_AND_HOLD)(
  "closes only a settled part: %s, held by %s",
  async (answer, hold) => {
    const h = setup(fakeCrewmate(), {
      hooks: { runsFor: () => (stopHook ? [STOP_HOOK] : []), copies: () => "" },
    });
    seedTask(h.tasks, {
      id: "program",
      title: "Cap the meter",
      status: "running",
      shape: { kind: "unclear", program: { script: "return 1;", bound: 1 } } as never,
    });
    vi.spyOn(h.supervisor["programs"], "awaits").mockReturnValue(true);
    const closes = vi
      .spyOn(h.supervisor["crewPrograms"], "closeProgramPart")
      .mockImplementation(async () => {});
    const sorting = h.supervisor["turns"]["sorting"];
    const sets = hold === HOOK ? 64 : 16;
    let part = 0;
    for (const declares of EVERY_DECLARED.slice(0, sets))
      for (const [after, { moves, early, come }] of Object.entries(AFTER))
        for (const sorted of SORTED) {
          const { put, goes } = HOLDS[hold] as Hold;
          if (sorted === "sorted, then its hold went" && !goes) continue;
          const id = `p${part++}`;
          const name = `${declares.join("+") || "nothing declared"}, held by ${hold}, ${sorted}, then ${after}`;
          const has = (kind: Declared) => declares.includes(kind);
          seedTask(h.tasks, {
            id,
            title: "Find the renderers",
            status: "idle",
            parentId: "program",
            shape: {
              kind: "unclear",
              program_part: { call: 0, hash: "h", label: "find" },
              ...(answer === "plain words" ? {} : { result_schema: { type: "object" } }),
            } as never,
          });
          put(h, id);
          const declared = {
            ...(answer === "a result it was asked for" ? { result: { files: ["meter.ts"] } } : {}),
            ...(has("request") ? { needsFirstmate: "Ask which limit applies." } : {}),
            ...(has("wait") ? { wait: { reason: "pick the limit" } } : {}),
            ...(has("checkBack") ? { checkBack: { minutes: 10, waitingFor: "its checks" } } : {}),
            ...(has("finished") ? { finished: true as const } : {}),
            ...(has("workWait") ? { workWait: BLOCKER } : {}),
            ...(has("finishes") ? { finishes: true as const } : {}),
          };
          const text = "Found one renderer.";
          if (early) {
            come(h, id);
            vi.setSystemTime(Date.now() + 1);
          }
          h.tasks.turns.recordReport(id, { text, declared });

          const answered =
            answer === "a result it was asked for" ||
            (answer === "plain words" && !has("request") && !has("wait"));
          const settled =
            answered &&
            !has("request") &&
            !has("checkBack") &&
            !has("finished") &&
            (hold === "nothing" || (hold === HOOK && has("finishes")));
          if (sorted !== "never sorted") {
            closes.mockClear();
            await sorting.sortReport(
              { id, title: "Find the renderers", crewmate: "crewmate 1" } as TaskRuntime,
              text,
              { filed: [], withdrawn: [] },
              declared,
            );
            expect(closes.mock.calls, `running: ${name}`).toEqual(settled ? [[id]] : []);
          }

          vi.setSystemTime(Date.now() + 1);
          if (sorted === "sorted, then its hold went") goes?.(h, id);
          if (!early) come(h, id);
          closes.mockClear();
          await h.supervisor["turns"].replayProgramPart(id);
          expect(closes.mock.calls, `reopened: ${name}`).toEqual(settled && !moves ? [[id]] : []);
        }
    expect(part).toBe(sets * 8 * (HOLDS[hold]?.goes ? 3 : 2));
  },
);
