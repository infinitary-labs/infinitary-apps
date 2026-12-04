import { afterEach, expect, it, vi } from "vitest";
import {
  bindDirections,
  fakeClockEachTest,
  setup,
  tick,
  toolsOf,
} from "../../../tests/helpers/firstmateHarness";
import { CorrectionCases } from "../decisions/correctionCases";
import { CORRECTION_CASES, CorrectionConsumer } from "../decisions/correctionConsumer";
import { CORRECTION_QUESTION, correctionState } from "../decisions/correctionQuestion";
import { CORRECTION_EXCERPT_BYTE_LIMIT } from "../decisions/correctionSources";
import { KnowledgeService } from "../knowledge/knowledgeService";
import { CardStore } from "../storage/cardStore";
import { DecisionStore } from "../storage/decisionStore";
import { InboxStore } from "../storage/inboxStore";

fakeClockEachTest();
const close: (() => void)[] = [];
afterEach(() => {
  for (const f of close.splice(0)) f();
});

async function fixture(pending = false, oldReply = false) {
  const h = setup({ silent: true });
  const project = { id: "harbor", name: "Harbor", path: "/projects/harbor" };
  const knowledge = new KnowledgeService({
    projects: { get: (id) => (id === project.id ? project : undefined), list: () => [project] },
  });
  const inbox = new InboxStore(h.db);
  const cards = new CardStore(h.db);
  const consumer = new CorrectionConsumer({
    inbox,
    ledger: new DecisionStore(h.db),
    now: () => Date.now(),
    exists: () => true,
    models: {
      allowsUse: () => true,
      decide: async () => ({
        correction: { value: "review", outcome: "answered", version: CORRECTION_QUESTION.version },
      }),
    },
  });
  close.push(() => {
    consumer.dispose();
    knowledge.close();
  });
  const cases = new CorrectionCases({
    consumer,
    inbox,
    cards,
    tasks: h.tasks,
    supervisor: h.supervisor,
    now: () => Date.now(),
    project: (id) => (id === project.id ? project : undefined),
    direction: (id) => {
      const read = knowledge.directions.read({ id: id.replace(/^d:/, "") });
      return read.state === "ready" ? read.direction : undefined;
    },
  });
  const agentOptions = (
    h.agent as unknown as {
      options: {
        correctionCard?: (id: string) => boolean;
        correctionPending?: (id: string) => boolean;
      };
    }
  ).options;
  agentOptions.correctionCard = (id) => cases.offering(id);
  agentOptions.correctionPending = (id) => cases.pendingCard(id);
  bindDirections(h.agent, knowledge);
  const state = correctionState(
    {
      latestReply: "For reviews, ask before changing scope.",
      preceding: [],
      unavailableContext: false,
    },
    CORRECTION_EXCERPT_BYTE_LIMIT,
  );
  if (!state) throw new Error("Correction input is missing.");
  consumer.enqueue(
    { key: "card:read-source", kind: "card", cardId: "source", at: Date.now() },
    state,
  );
  await consumer.drain();
  const inputId = inbox.allFor(CORRECTION_CASES)[0]?.id;
  if (inputId === undefined) throw new Error("Correction case is missing.");
  await cases.handle({
    op: "offer",
    inputId,
    projectId: project.id,
    text: "Ask before changing review scope.",
  });
  h.supervisor.cards.closeOut({ kind: "firstmate" }, "turn-end");
  const offer = consumer.input(inputId)?.offer;
  if (!offer?.cardOfferId) throw new Error("Correction offer is missing.");
  h.supervisor.cards.seen(offer.cardId, offer.cardOfferId);
  if (oldReply) {
    h.supervisor.cardActions.replyToCard(offer.cardId, "Ask before changing release scope.");
    await tick();
  }
  if (pending) h.supervisor.cards.close(offer.cardId, { kind: "firstmate" });
  else await cases.handle({ op: "ignore", inputId });
  vi.advanceTimersByTime(5);
  const write = async (id: string) => {
    const result = await toolsOf(h.specs)
      .get("app_change")
      ?.execute(id, {
        action: "direction",
        value: {
          op: "add",
          id,
          scope: project.id,
          text: "Ask before changing release scope.",
          from: offer.cardId,
        },
        evidence: "The captain asked in the card reply.",
      });
    return result?.content[0]?.text ?? "";
  };
  return { ...h, cases, consumer, inputId, offer, knowledge, write };
}

it("enforces the approved checked-source rule for replies read during a live steer", async () => {
  const h = await fixture();
  await h.agent.converse("Summarize the current review.");
  h.session.holdSteers();
  h.supervisor.cardActions.replyToCard(h.offer.cardId, "Ask before changing release scope.");
  await tick();
  expect(await h.write("unread-reply")).toContain("Direction refused");
  h.session.readSteers();
  await tick();
  expect(await h.write("read-reply")).not.toContain("Direction refused");
  const saved = h.knowledge.directions.read({ id: "read-reply" });
  expect(saved).toMatchObject({
    state: "ready",
    direction: { heard: { from: "card", card: h.offer.cardId } },
  });
  h.supervisor.cardActions.replyToCard(
    h.offer.cardId,
    "Also ask before changing release scope, including hotfixes.",
  );
  await tick();
  expect(await h.write("newer-unread")).toContain("Direction refused");
  h.session.readSteers();
  await tick();
  await h.write("newer-read");
  expect(h.knowledge.directions.read({ id: "newer-read" })).toMatchObject({
    state: "ready",
    direction: { heard: { from: "card", card: h.offer.cardId } },
  });
});

it("accepts a read reply that starts its own turn", async () => {
  const h = await fixture();
  h.supervisor.cardActions.replyToCard(h.offer.cardId, "Ask before changing release scope.");
  await tick();
  await h.write("idle-reply");
  expect(h.knowledge.directions.read({ id: "idle-reply" })).toMatchObject({
    state: "ready",
    direction: { heard: { from: "card", card: h.offer.cardId } },
  });
});

it("accepts a parked card reply only when the next turn reads it", async () => {
  const h = await fixture();
  await h.agent.converse("Summarize the current review.");
  h.session.holdSteers();
  h.supervisor.cardActions.replyToCard(h.offer.cardId, "Ask before changing release scope.");
  await tick();
  expect(await h.write("parked-unread")).toContain("Direction refused");
  await toolsOf(h.specs).get("emit_card")?.execute("review-answer", {
    title: "The review is complete",
    body: "<p>The review is complete.</p>",
    answering: true,
  });
  h.session.emitTurnEnd("Checked the review.");
  h.session.resolveNextPrompt();
  await tick();
  h.agent.pokeInbox();
  for (let i = 0; i < 4; i += 1) await tick();
  expect(h.session.prompts.at(-1)).toContain("Ask before changing release scope.");
  await h.write("parked-read");
  expect(h.knowledge.directions.read({ id: "parked-read" })).toMatchObject({
    state: "ready",
    direction: { heard: { from: "card", card: h.offer.cardId } },
  });
});

it("does not use a freshly read reply while the ended correction case is pending", async () => {
  const h = await fixture(true);
  expect(h.supervisor.cards.past(h.offer.cardId)?.ending).toBeDefined();
  expect(h.cases.pendingCard(h.offer.cardId)).toBe(true);
  h.supervisor.cardActions.replyToCard(h.offer.cardId, "Ask before changing release scope.");
  await tick();
  const line = h.supervisor.cards.thread(h.offer.cardId).messages.at(-1)?.id;
  if (line === undefined) throw new Error("The fresh reply is missing.");
  expect(h.supervisor.overrides.freshReplyAfterEnd(h.offer.cardId, line)).toBe(true);
  expect(await h.write("pending-reply")).toContain("Direction refused");
  expect(h.knowledge.directions.read({ id: "pending-reply" })).toEqual({ state: "missing" });
});

it("does not reuse a read reply written before the correction card ended", async () => {
  const h = await fixture(false, true);
  expect(await h.write("old-reply")).toContain("Direction refused");
  expect(h.knowledge.directions.read({ id: "old-reply" })).toEqual({ state: "missing" });
});
