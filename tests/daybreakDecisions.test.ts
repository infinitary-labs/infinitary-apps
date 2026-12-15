import { afterEach, describe, expect, it } from "vitest";
import { AdaptedDecisionModel } from "../src/core/decisions/decisionModel";
import { tagQuestions, tagState } from "../src/core/decisions/tagQuestion";
import { daybreakRuntime } from "../src/core/pi/daybreakRuntime";
import { catalogRefreshesSettled } from "../src/core/pi/modelRuntime";
import { createPiSessionFactory } from "../src/core/pi/session";
import type { QuestionTurnsOptions } from "../src/core/session/questionTurns";
import type { ModelSession } from "../src/core/session/session";
import { type DaybreakSelection, supportsDaybreak } from "../src/shared/daybreak";
import { decisionAnswerSchema } from "../src/shared/decisions";
import { daybreakProvider } from "./helpers/daybreakProvider";
import { scratchDir } from "./helpers/scratchDirs";

// The accepted Daybreak failure rule covers Decisions and forbids automatic continuation or account substitution.
const providers: Awaited<ReturnType<typeof daybreakProvider>>[] = [];
const sessions: ModelSession[] = [];
afterEach(async () => {
  for (const session of sessions) session.dispose();
  await Promise.all(sessions.splice(0).map((session) => session.closed()));
  await catalogRefreshesSettled();
  for (const provider of providers.splice(0)) await provider.close();
});

const tags = [
  { name: "bug", description: "Fix incorrect behavior." },
  { name: "documentation", description: "Change documentation." },
  { name: "tests", description: "Change verification of application behavior." },
];
const state = tagState({
  project: "Desktop app",
  title: "Explain retained input after a Daybreak failure",
  goal: "Keep the message pending and show how to retry from the existing failure card.",
});
const caller = { purpose: "tags", use: "tags" as const };

async function fixture(enabled = true) {
  const provider = await daybreakProvider();
  providers.push(provider);
  const raw = await provider.runtime("account-work");
  const records: DaybreakSelection[] = [];
  const runtime = daybreakRuntime(raw, {
    read: () => ({ accountId: "acct_work", enabled, generation: 0 }),
    supports: supportsDaybreak,
    record: (selection) => records.push(selection),
  });
  const model = raw.getModel("openai-codex", "gpt-6.2-sol");
  if (!model) throw new Error("The pinned Pi catalog must contain the requested model.");
  const factory = createPiSessionFactory({ agentDir: scratchDir("daybreak-decisions-agent-") });
  const bindings: string[] = [];
  const options: QuestionTurnsOptions = {
    homeDir: scratchDir("daybreak-decisions-home-"),
    availableModels: () => [{ provider: model.provider, id: model.id, slot: "low" }],
    quotaModels: () => undefined,
    selectAccount: () => {
      bindings.push("acct_work");
      return "acct_work";
    },
    flagshipAccountId: () => null,
    runtimeFor: async () => runtime,
    sessions: {
      pi: {
        ...factory,
        open: async (spec) => {
          const session = await factory.open(spec);
          sessions.push(session);
          return session;
        },
      },
    },
  };
  return { provider, records, bindings, adapter: new AdaptedDecisionModel(options) };
}

function recordWire(
  scenario: string,
  f: Awaited<ReturnType<typeof fixture>>,
  answers: unknown,
): void {
  console.log(
    "DAYBREAK_DECISIONS",
    JSON.stringify({
      scenario,
      bindings: f.bindings,
      requests: f.provider.requests.map(({ account, transport, body }) => ({
        account,
        transport,
        model: body.model,
        access_programs: body.access_programs,
      })),
      answers,
    }),
  );
}

const scenarios = [undefined, "standard", "daybreak_red"].flatMap((reported) =>
  [false, true].map((together) => ({ reported, together })),
);

describe("Daybreak decision operations through real Pi", () => {
  it.each(scenarios)(
    "stops the operation for $reported with together=$together",
    async ({ reported, together }) => {
      const f = await fixture();
      f.provider.report(reported);
      const { questions } = tagQuestions(tags.slice(0, 2));
      const run = await f.adapter.decide(
        { ...caller, together },
        state,
        questions,
        new AbortController().signal,
      );
      expect(f.provider.requests).toHaveLength(1);
      expect(f.bindings).toEqual(["acct_work"]);
      expect(f.provider.requests[0]).toMatchObject({
        account: "account-work",
        body: { model: "gpt-6.2-sol", access_programs: { cyber: "daybreak_blue" } },
      });
      const failure = f.records.find((record) => record.failure !== undefined);
      expect(failure).toMatchObject({
        accountId: "acct_work",
        requested: true,
        sent: true,
        failure: "unconfirmed",
      });
      const answers = Object.fromEntries(
        Object.entries(run.answers).map(([id, answer]) => [
          id,
          decisionAnswerSchema.parse(JSON.parse(JSON.stringify(answer))),
        ]),
      );
      for (const [id, question] of Object.entries(questions)) {
        const answer = answers[id];
        expect(answer).toMatchObject({
          value: question.abstain,
          outcome: "failed",
          reason: "daybreak",
          daybreakFailure: failure,
        });
      }
      expect(answers.tag1).toMatchObject({ partialText: "OK" });
      if (together) expect(answers.tag2).toMatchObject({ partialText: "OK" });
      else {
        expect(answers.tag2).not.toHaveProperty("partialText");
        expect(answers.tag2).not.toHaveProperty("source");
      }
      recordWire(`${reported ?? "missing"}:together=${together}`, f, answers);
    },
  );

  it("preserves earlier results and stops the remaining question after a later failure", async () => {
    const f = await fixture();
    const push = f.provider.requests.push;
    f.provider.requests.push = function (...requests) {
      const count = push.apply(this, requests);
      if (count === 2) f.provider.report("standard");
      return count;
    };
    const { questions } = tagQuestions(tags);
    const run = await f.adapter.decide(caller, state, questions, new AbortController().signal);
    expect(f.provider.requests).toHaveLength(2);
    expect(run.answers.tag1).toMatchObject({ outcome: "failed", reason: "unparsed" });
    expect(run.answers.tag1).not.toHaveProperty("daybreakFailure");
    const failure = f.records.find((record) => record.failure !== undefined);
    expect(failure).toBeDefined();
    expect(run.answers.tag2).toMatchObject({ daybreakFailure: failure, partialText: "OK" });
    expect(run.answers.tag3).toMatchObject({ daybreakFailure: failure, reason: "daybreak" });
    expect(run.answers.tag3).not.toHaveProperty("partialText");
    expect(run.answers.tag3).not.toHaveProperty("source");
    recordWire("later-failure", f, run.answers);
  });

  it("preserves ordinary off behavior when a reply is not a declared option", async () => {
    const f = await fixture(false);
    f.provider.report("standard");
    const { questions } = tagQuestions(tags.slice(0, 2));
    const run = await f.adapter.decide(caller, state, questions, new AbortController().signal);
    expect(f.provider.requests).toHaveLength(2);
    for (const request of f.provider.requests) expect(request.body.access_programs).toBeUndefined();
    for (const answer of Object.values(run.answers)) {
      expect(answer).toMatchObject({ outcome: "failed", reason: "unparsed" });
      expect(answer).not.toHaveProperty("daybreakFailure");
    }
    recordWire("off-unparsed", f, run.answers);
  });

  it("does not carry the failed operation into an independently requested operation", async () => {
    const f = await fixture();
    f.provider.report("standard");
    const { questions } = tagQuestions(tags.slice(0, 2));
    await f.adapter.decide(caller, state, questions, new AbortController().signal);
    expect(f.provider.requests).toHaveLength(1);
    f.provider.report("daybreak_blue");
    const next = await f.adapter.decide(caller, state, questions, new AbortController().signal);
    expect(f.provider.requests).toHaveLength(3);
    expect(f.records.filter((record) => record.phase === "confirmed")).toHaveLength(2);
    for (const answer of Object.values(next.answers)) {
      expect(answer).toMatchObject({ outcome: "failed", reason: "unparsed" });
      expect(answer).not.toHaveProperty("daybreakFailure");
    }
    recordWire("independent-operation", f, next.answers);
  });
});
