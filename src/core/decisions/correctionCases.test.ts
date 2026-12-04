import type { KnowledgeDirectionChange } from "@shared/knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
} from "../../../tests/helpers/crewHarness";
import { heardFromActor } from "../dispatcher/catalogDispatch";
import { KnowledgeService } from "../knowledge/knowledgeService";
import { createAppTools } from "../pi/appTools";
import { ActivityStore } from "../storage/activityStore";
import { DecisionStore } from "../storage/decisionStore";
import { FIRSTMATE_RECIPIENT, INBOX_DEDUPE_WINDOW_MS } from "../storage/inboxStore";
import { seedTask } from "../tasks/seedTask";
import { recentFeed } from "../tasks/taskFeed";
import { CorrectionCases } from "./correctionCases";
import { CORRECTION_CASES, CORRECTION_QUESTIONS, CorrectionConsumer } from "./correctionConsumer";
import { CORRECTION_QUESTION, correctionState } from "./correctionQuestion";
import { CORRECTION_EXCERPT_BYTE_LIMIT, CorrectionSources } from "./correctionSources";

/** Intent: the approved independent offer must save only via the existing
 * direction owner, remain pending on failure, recover by typed identity and
 * preserve source gates. Real card actions/SQLite/knowledge writes exercise
 * those effects; the disposable model receipt does not prove recognition. */
fakeCrewTimersEachTest();
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanup.splice(0)) close();
});
async function fixture() {
  const crewmate = fakeCrewmate();
  const h = setup(crewmate);
  const projects = [{ id: "sample-project", name: "Sample project", path: "/projects/sample" }];
  const knowledge = new KnowledgeService({
    projects: { get: (id) => projects.find((p) => p.id === id), list: () => projects },
  });
  const consumer = new CorrectionConsumer({
    inbox: h.inbox,
    ledger: new DecisionStore(h.db),
    now: () => 1_000,
    exists: () => true,
    models: {
      allowsUse: () => true,
      decide: async () => ({
        correction: { value: "review", outcome: "answered", version: CORRECTION_QUESTION.version },
      }),
    },
  });
  cleanup.push(() => {
    consumer.dispose();
    knowledge.close();
  });
  const options = {
    consumer,
    inbox: h.inbox,
    cards: h.cardStore,
    tasks: h.tasks,
    supervisor: h.supervisor,
    now: () => 1_000,
    project: (id: string) => projects.find((p) => p.id === id),
    direction: (id: string) => {
      const read = knowledge.directions.read({ id: id.replace(/^d:/, "") });
      return read.state === "ready" ? read.direction : undefined;
    },
  };
  const cases = new CorrectionCases(options);
  h.supervisor.cards.setDirectionRetention((...args) => cases.retains(...args));
  seedTask(h.tasks, {
    id: "original-work",
    title: "Review the current work",
    status: "running",
    repoId: projects[0]?.id,
  });
  const originalCard = h.supervisor.cards.addFirstmateCard({
    id: "original-approval",
    taskId: "original-work",
    title: "Review the current work",
    body: "<p>The original work has its own choice.</p>",
    actions: [{ id: "approve", label: "Approve", default: true }],
  });
  h.supervisor.cards.closeOut({ kind: "firstmate" }, "turn-end");
  const before = h.tasks.get("original-work");
  const text = "For the next 3 reviews, keep the proposed scope unchanged.";
  const state = correctionState(
    { latestReply: text, preceding: [], unavailableContext: false },
    CORRECTION_EXCERPT_BYTE_LIMIT,
  );
  if (!state) throw new Error("The source fixture must fit.");
  consumer.enqueue(
    {
      key: "card:source-input",
      kind: "card",
      cardId: originalCard,
      taskId: "original-work",
      at: 1_000,
    },
    state,
  );
  await consumer.drain();
  const inputId = h.inbox.allFor(CORRECTION_CASES)[0]?.id;
  if (inputId === undefined) throw new Error("The fixture has no flagged case.");
  await cases.handle({ op: "offer", inputId, projectId: projects[0]?.id, text });
  h.supervisor.cards.closeOut({ kind: "firstmate" }, "turn-end");
  const offer = consumer.input(inputId)?.offer;
  if (!offer) throw new Error("The fixture has no proposed offer.");
  return {
    ...h,
    crewmate,
    cases,
    options,
    consumer,
    knowledge,
    projects,
    text,
    inputId,
    offer,
    originalCard,
    before,
  };
}

function selectedHeard(h: Awaited<ReturnType<typeof fixture>>, offer: typeof h.offer) {
  const wake = h.inbox
    .allFor(FIRSTMATE_RECIPIENT)
    .find(
      (row) =>
        row.facts?.kind === "correction-review" &&
        row.facts.inputId === h.inputId &&
        row.facts.selected === true,
    );
  if (!wake) throw new Error("The selected correction wake is missing.");
  h.inbox.markDelivered([wake.id]);
  const heard = h.cases.heardFor(new Set([wake.id]), {
    op: offer.expectedRevision === undefined ? "add" : "revise",
    id: offer.directionId,
    text: offer.text,
    scope: offer.projectId,
    expectedRevision: offer.expectedRevision,
  });
  expect(heard).toMatchObject({ from: "card", card: offer.cardId });
  if (!heard) throw new Error("The selected offer lacks checked provenance.");
  return heard;
}

function directionTool(
  h: Awaited<ReturnType<typeof fixture>>,
  read: Set<number>,
  cited = h.offer.cardId,
) {
  const tools = createAppTools({
    actor: () => ({ kind: "firstmate", wake: "captain" }),
    correctionCard: (id) => h.cases.offering(id),
    correctionHeard: (change) => h.cases.heardFor(read, change),
    heard: () => ({ ok: true, heard: { from: "card", card: h.offer.cardId } }),
    dispatch: async (channel, args, actor) => {
      if (channel === "inf:knowledge:directions")
        return h.knowledge.directions.page({ scope: "all" }) as never;
      if (channel !== "inf:knowledge:direction:set")
        throw new Error(`Unexpected channel ${channel}`);
      const [change] = heardFromActor(
        channel,
        args as [KnowledgeDirectionChange],
        actor?.kind === "firstmate" ? actor : { kind: "captain" },
      );
      return h.knowledge.directions.change(change) as never;
    },
  });
  const change = tools.find((tool) => tool.name === "app_change");
  if (!change) throw new Error("The direction action is missing.");
  return (text: string) =>
    change.run({
      action: "direction",
      evidence: "Keep the displayed project instruction.",
      value: {
        op: "add",
        id: h.offer.directionId,
        scope: h.offer.projectId,
        text,
        from: cited,
      },
    });
}

describe("independent correction offers", () => {
  it("binds the approved Keep only to the read selected wake and exact offer", async () => {
    const h = await fixture();
    const change = {
      op: "add",
      id: h.offer.directionId,
      text: h.offer.text,
      scope: h.offer.projectId,
    };
    expect(h.cases.heardFor(new Set(), change)).toBeUndefined();
    h.supervisor.cardActions.act(h.offer.cardId, h.offer.keepActionId, "chrome");
    const wake = h.inbox
      .allFor(FIRSTMATE_RECIPIENT)
      .find((row) => row.facts?.kind === "correction-review" && row.facts.selected === true);
    if (!wake) throw new Error("The selected wake is missing.");
    h.inbox.markDelivered([wake.id]);
    const read = new Set([wake.id]);
    expect(h.cases.heardFor(new Set(), change)).toBeUndefined();
    expect(h.cases.heardFor(read, { ...change, id: "another-direction" })).toBeUndefined();
    expect(h.cases.heardFor(read, { ...change, text: `${change.text} More.` })).toBeUndefined();
    expect(h.cases.heardFor(read, { ...change, scope: "another-project" })).toBeUndefined();
    expect(
      h.cases.heardFor(read, { ...change, op: "revise", expectedRevision: 1 }),
    ).toBeUndefined();
    expect(h.cases.heardFor(read, change)).toMatchObject({ from: "card", card: h.offer.cardId });
    h.knowledge.directions.change({
      op: "add",
      id: h.offer.directionId,
      scope: h.offer.projectId,
      text: "A different instruction was saved first.",
      reason: "The direction moved on.",
    });
    expect(h.cases.heardFor(read, change)).toBeUndefined();
  });

  it("recovers a legacy selected wake only from the current confirmed offer", async () => {
    const h = await fixture();
    h.supervisor.cardActions.act(h.offer.cardId, h.offer.keepActionId, "chrome");
    const wake = h.inbox
      .allFor(FIRSTMATE_RECIPIENT)
      .find((row) => row.facts?.kind === "correction-review" && row.facts.selected === true);
    if (!wake || wake.facts?.kind !== "correction-review")
      throw new Error("The selected wake is missing.");
    const { selectedId: _selectedId, ...legacy } = wake.facts;
    h.inbox.revise(wake.id, { facts: legacy });
    h.inbox.markDelivered([wake.id]);
    const read = new Set([wake.id]);
    const change = {
      op: "add",
      id: h.offer.directionId,
      text: h.offer.text,
      scope: h.offer.projectId,
    };
    expect(h.cases.heardFor(read, change)).toMatchObject({ from: "card", card: h.offer.cardId });
    h.inbox.recordOnce("card:source-input", "correction-save:another-confirmed-offer");
    expect(h.cases.heardFor(read, change)).toBeUndefined();
    h.cardStore.reopen(h.offer.cardId);
    expect(h.cases.heardFor(read, change)).toBeUndefined();
  });

  it("keeps the revised offer actually displayed before the choice", async () => {
    const h = await fixture();
    const revised = "Ask before adding scope in every review.";
    await h.cases.handle({
      op: "offer",
      inputId: h.inputId,
      projectId: h.offer.projectId,
      text: revised,
    });
    expect(h.supervisor.cards.shown(h.offer.cardId)?.body).toContain(revised);
    h.supervisor.cardActions.act(h.offer.cardId, h.offer.keepActionId, "chrome");
    const chosen = h.consumer.input(h.inputId)?.offer;
    expect(chosen?.text).toBe(revised);
    if (!chosen) throw new Error("The displayed offer was not retained.");
    const heard = selectedHeard(h, chosen);
    expect(heard).toMatchObject({ from: "card", card: h.offer.cardId });
    const wake = h.inbox
      .inFlight(FIRSTMATE_RECIPIENT)
      .find((row) => row.facts?.kind === "correction-review" && row.facts.selected === true);
    if (!wake) throw new Error("The selected wake is missing.");
    expect(
      h.cases.heardFor(new Set([wake.id]), {
        op: "add",
        id: chosen.directionId,
        scope: chosen.projectId,
        text: h.offer.text,
      }),
    ).toBeUndefined();
    h.knowledge.directions.change({
      op: "add",
      id: chosen.directionId,
      scope: chosen.projectId,
      text: chosen.text,
      reason: "The captain kept the displayed wording.",
      heard,
    });
    expect(await h.cases.handle({ op: "recover", inputId: h.inputId })).toMatchObject({
      status: "kept",
      direction: { text: revised },
    });
  });

  it("does not report Kept for matching words without the confirmed source", async () => {
    const h = await fixture();
    h.supervisor.cardActions.act(h.offer.cardId, h.offer.keepActionId, "chrome");
    h.knowledge.directions.change({
      op: "add",
      id: h.offer.directionId,
      text: h.offer.text,
      scope: h.offer.projectId,
      reason: "The saved direction lacks checked provenance.",
    });
    expect(await h.cases.handle({ op: "recover", inputId: h.inputId })).toMatchObject({
      status: "not-kept",
    });
    expect(h.cardStore.messages(h.originalCard)).toEqual([]);
    expect(h.tasks.capture.openCardTaskFor(h.offer.cardId)).toBeDefined();
  });

  it("keeps only its own task pending until an exact saved readback, and recovers once", async () => {
    const h = await fixture();
    const own = h.tasks.capture.openCardTaskFor(h.offer.cardId);
    expect(own).toBeDefined();
    expect(h.tasks.get("original-work")?.gate).toEqual(h.before?.gate);
    const sourceActions = h.cardStore.get(h.originalCard)?.actions;
    h.supervisor.cardActions.act(h.offer.cardId, h.offer.keepActionId, "chrome");
    expect(h.supervisor.cards.has(h.offer.cardId)).toBe(false);
    expect(h.tasks.capture.openCardTaskFor(h.offer.cardId)?.id).toBe(own?.id);
    expect(h.tasks.get("original-work")?.gate).toEqual(h.before?.gate);
    expect(h.cardStore.get(h.originalCard)?.actions).toEqual(sourceActions);
    const selected = () =>
      h.inbox
        .allFor(FIRSTMATE_RECIPIENT)
        .filter((row) => row.facts?.kind === "correction-review" && row.facts.selected === true);
    expect(selected()).toHaveLength(1);
    expect(selected()[0]?.facts).toMatchObject({ inputId: h.inputId });
    new CorrectionCases(h.options).sweep();
    expect(selected()).toHaveLength(1);
    expect(await h.cases.handle({ op: "recover", inputId: h.inputId })).toMatchObject({
      status: "not-kept",
    });
    expect(h.cardStore.messages(h.originalCard)).toEqual([]);
    h.knowledge.directions.change({
      op: "add",
      id: h.offer.directionId,
      text: h.offer.text,
      scope: h.offer.projectId,
      reason: "The captain chose the exact project offer.",
      heard: selectedHeard(h, h.offer),
    });
    // A quit after storage but before the success callback uses the same typed case.
    const recovered = new CorrectionCases(h.options);
    expect(await recovered.handle({ op: "recover", inputId: h.inputId })).toMatchObject({
      status: "kept",
    });
    expect(h.tasks.capture.openCardTaskFor(h.offer.cardId)).toBeUndefined();
    const receipt = h.cardStore.messages(h.originalCard);
    expect(receipt).toHaveLength(1);
    expect(receipt[0]?.text).toContain(h.offer.text);
    await recovered.handle({ op: "recover", inputId: h.inputId });
    expect(h.cardStore.messages(h.originalCard)).toEqual(receipt);
    const saved = h.knowledge.directions.read({ id: h.offer.directionId.replace(/^d:/, "") });
    expect(saved.state === "ready" && saved.direction).toMatchObject({
      text: h.text,
      scope: h.offer.projectId,
      revision: 1,
    });
  });

  it("declines without writing a direction or changing the source gate", async () => {
    const h = await fixture();
    h.supervisor.cardActions.act(h.offer.cardId, h.offer.declineActionId, "chrome");
    expect(h.consumer.input(h.inputId)).toBeUndefined();
    expect(
      h.knowledge.directions.read({ id: h.offer.directionId.replace(/^d:/, "") }),
    ).toMatchObject({ state: "missing" });
    expect(h.tasks.get("original-work")?.gate).toEqual(h.before?.gate);
  });

  it("honors an explicit written keep through the existing writer without a second choice", async () => {
    const h = await fixture();
    h.supervisor.cardActions.replyToCard(
      h.offer.cardId,
      "Keep that exact wording for this project.",
      undefined,
      { id: "written-keep-1", offerId: h.offer.cardOfferId },
    );
    const written = h.cardStore
      .observations(h.offer.cardId)
      .findLast((row) => h.cardStore.captainInput(row.id) !== undefined);
    if (!written) throw new Error("The actual written request was not captured.");
    expect(
      await h.cases.handle({ op: "recover", inputId: h.inputId, explicitSourceId: written.id }),
    ).toMatchObject({ status: "not-kept" });
    h.knowledge.directions.change({
      op: "add",
      id: h.offer.directionId,
      scope: h.offer.projectId,
      text: h.offer.text,
      reason: "The captain explicitly asked to keep the offered instruction.",
      heard: selectedHeard(h, h.offer),
    });
    h.cases.saved(h.offer.directionId);
    expect(await h.cases.handle({ op: "recover", inputId: h.inputId })).toMatchObject({
      status: "kept",
    });
    expect(h.tasks.capture.openCardTaskFor(h.offer.cardId)).toBeUndefined();
    expect(h.supervisor.cards.has(h.offer.cardId)).toBe(false);
    expect(h.cardStore.messages(h.originalCard)).toHaveLength(1);
  });

  it("does not carry an earlier written keep onto newly proposed wording", async () => {
    const h = await fixture();
    h.supervisor.cardActions.replyToCard(
      h.offer.cardId,
      "Keep this exact project instruction.",
      undefined,
      {
        id: "written-keep-2",
        offerId: h.offer.cardOfferId,
      },
    );
    const observed = h.cardStore
      .observations(h.offer.cardId)
      .findLast((entry) => h.cardStore.captainInput(entry.id) !== undefined);
    if (!observed) throw new Error("The actual written request was not recorded.");
    await h.cases.handle({ op: "recover", inputId: h.inputId, explicitSourceId: observed.id });
    await expect(h.cases.handle({ op: "ignore", inputId: h.inputId })).rejects.toThrow(
      "pending saving",
    );
    const messageId = h.supervisor.cards.thread(h.offer.cardId).messages.at(-1)?.id;
    await h.cases.handle({
      op: "offer",
      inputId: h.inputId,
      projectId: h.offer.projectId,
      text: "Ask before changing scope in every review.",
      reply: "This different wording needs its own choice.",
      answersMessage: messageId,
    });
    expect(h.consumer.input(h.inputId)?.explicitSourceId).toBeUndefined();
    expect(h.consumer.input(h.inputId)?.choiceOfferId).toBeUndefined();
    expect(await h.cases.handle({ op: "recover", inputId: h.inputId })).toMatchObject({
      status: "choice-pending",
    });
    expect(h.cardStore.messages(h.originalCard)).toEqual([]);
  });

  it("answers a wording reply on the same offer and retains the replacement revision", async () => {
    const h = await fixture();
    const existing = h.knowledge.directions.change({
      op: "add",
      scope: h.offer.projectId,
      text: "Review the original scope.",
      reason: "An existing project instruction.",
    });
    await h.cases.handle({
      op: "offer",
      inputId: h.inputId,
      projectId: h.offer.projectId,
      directionId: existing.direction.id,
      expectedRevision: existing.direction.revision,
      text: h.text,
    });
    h.supervisor.cards.closeOut({ kind: "firstmate" }, "turn-end");
    const revised =
      "For the next 3 reviews, keep the proposed scope unchanged; ask before adding scope.";
    h.supervisor.cardActions.replyToCard(h.offer.cardId, `Use this wording instead: ${revised}`);
    const messageId = h.supervisor.cards.thread(h.offer.cardId).messages.at(-1)?.id;
    if (messageId === undefined) throw new Error("The actual wording reply is missing.");
    await h.cases.handle({
      op: "offer",
      inputId: h.inputId,
      projectId: h.offer.projectId,
      text: revised,
      reply: "I changed the proposed wording.",
      answersMessage: messageId,
    });
    h.supervisor.cards.closeOut({ kind: "firstmate" }, "turn-end");
    const offer = h.consumer.input(h.inputId)?.offer;
    if (!offer) throw new Error("The revised offer is missing.");
    expect(offer).toMatchObject({
      cardId: h.offer.cardId,
      directionId: existing.direction.id,
      expectedRevision: existing.direction.revision,
      text: revised,
    });
    h.supervisor.cardActions.act(h.offer.cardId, h.offer.keepActionId, "chrome");
    const saved = h.knowledge.directions.change({
      op: "revise",
      id: existing.direction.id,
      expectedRevision: existing.direction.revision,
      text: revised,
      reason: "The captain kept the revised wording.",
      heard: selectedHeard(h, offer),
    });
    h.cases.saved(existing.direction.id);
    expect(h.consumer.input(h.inputId)?.offer?.savedRevision).toBe(saved.direction.revision);
    expect(h.cardStore.messages(h.originalCard).at(-1)?.text).toContain(revised);
  });

  it("binds Keep to the displayed offer while its replacement is staged", async () => {
    const h = await fixture();
    h.supervisor.cardActions.replyToCard(h.offer.cardId, "Consider a different wording.");
    const messageId = h.supervisor.cards.thread(h.offer.cardId).messages.at(-1)?.id;
    if (messageId === undefined) throw new Error("The wording request is missing.");
    const revised = "Ask before adding any scope to future reviews.";
    await h.cases.handle({
      op: "offer",
      inputId: h.inputId,
      projectId: h.offer.projectId,
      text: revised,
      reply: "I changed the proposed wording.",
      answersMessage: messageId,
    });
    expect(h.supervisor.cards.shown(h.offer.cardId)?.offerId).toBe(h.offer.cardOfferId);
    expect(h.consumer.input(h.inputId)?.offer?.text).toBe(revised);
    h.supervisor.cardActions.act(h.offer.cardId, h.offer.keepActionId, "chrome");
    expect(h.consumer.input(h.inputId)?.offer?.text).toBe(h.text);
    const heard = selectedHeard(h, h.offer);
    const saved = h.knowledge.directions.change({
      op: "add",
      id: h.offer.directionId,
      scope: h.offer.projectId,
      text: h.text,
      reason: "The captain kept the displayed wording.",
      heard,
    });
    h.cases.saved(saved.direction.id);
    expect(h.consumer.input(h.inputId)?.offer?.savedRevision).toBe(saved.direction.revision);
  });

  it("routes explicit correction citations through the exact-offer guard", async () => {
    const h = await fixture();
    const read = new Set<number>();
    const write = directionTool(h, read);
    const savedId = h.offer.directionId.replace(/^d:/, "");
    expect((await write(h.offer.text)).text).toContain("Direction refused");
    expect(h.knowledge.directions.read({ id: savedId })).toMatchObject({ state: "missing" });
    h.supervisor.cardActions.act(h.offer.cardId, h.offer.keepActionId, "chrome");
    const wake = h.inbox
      .allFor(FIRSTMATE_RECIPIENT)
      .find(
        (row) =>
          row.facts?.kind === "correction-review" &&
          row.facts.inputId === h.inputId &&
          row.facts.selected,
      );
    if (!wake) throw new Error("The selected correction wake is missing.");
    h.inbox.markDelivered([wake.id]);
    read.add(wake.id);
    expect((await write("An unrelated project instruction.")).text).toContain("Direction refused");
    expect(h.knowledge.directions.read({ id: savedId })).toMatchObject({ state: "missing" });
    expect((await write(h.offer.text)).text).not.toContain("Direction refused");
    expect(h.knowledge.directions.read({ id: savedId })).toMatchObject({
      state: "ready",
      direction: { text: h.offer.text, heard: { from: "card", card: h.offer.cardId } },
    });
  });

  it("refuses a different correction card as the source of a selected write", async () => {
    const h = await fixture();
    const state = correctionState(
      { latestReply: h.text, preceding: [], unavailableContext: false },
      CORRECTION_EXCERPT_BYTE_LIMIT,
    );
    if (!state) throw new Error("The second correction does not fit.");
    h.consumer.enqueue(
      {
        key: "card:second-source",
        kind: "card",
        cardId: h.originalCard,
        taskId: "original-work",
        at: 1_001,
      },
      state,
    );
    await h.consumer.drain();
    const secondId = h.inbox.allFor(CORRECTION_CASES).find((row) => row.id !== h.inputId)?.id;
    if (secondId === undefined) throw new Error("The second correction is missing.");
    await h.cases.handle({
      op: "offer",
      inputId: secondId,
      projectId: h.offer.projectId,
      text: "Ask before changing the release plan.",
    });
    const second = h.consumer.input(secondId)?.offer;
    if (!second) throw new Error("The second correction offer is missing.");
    h.supervisor.cardActions.act(h.offer.cardId, h.offer.keepActionId, "chrome");
    const wake = h.inbox
      .allFor(FIRSTMATE_RECIPIENT)
      .find(
        (row) =>
          row.facts?.kind === "correction-review" &&
          row.facts.inputId === h.inputId &&
          row.facts.selected,
      );
    if (!wake) throw new Error("The selected wake is missing.");
    h.inbox.markDelivered([wake.id]);
    const read = new Set([wake.id]);
    expect((await directionTool(h, read, second.cardId)(h.text)).text).toContain(
      "Direction refused",
    );
    expect(
      h.knowledge.directions.read({ id: h.offer.directionId.replace(/^d:/, "") }),
    ).toMatchObject({ state: "missing" });
    expect((await directionTool(h, read)(h.text)).text).not.toContain("Direction refused");
  });

  it("keeps a declined correction card out of generic direction citations", async () => {
    const h = await fixture();
    h.supervisor.cardActions.act(h.offer.cardId, h.offer.declineActionId, "chrome");
    expect(h.consumer.input(h.inputId)).toBeUndefined();
    expect(h.cases.offering(h.offer.cardId)).toBe(true);
    expect(h.cases.offering(h.originalCard)).toBe(false);
    const write = directionTool(h, new Set());
    expect((await write(h.offer.text)).text).toContain("Direction refused");
    expect(
      h.knowledge.directions.read({ id: h.offer.directionId.replace(/^d:/, "") }),
    ).toMatchObject({
      state: "missing",
    });
  });

  it("keeps a completed correction card out of generic direction citations", async () => {
    const h = await fixture();
    h.supervisor.cardActions.act(h.offer.cardId, h.offer.keepActionId, "chrome");
    const heard = selectedHeard(h, h.offer);
    h.knowledge.directions.change({
      op: "add",
      id: h.offer.directionId,
      scope: h.offer.projectId,
      text: h.text,
      reason: "The captain kept the displayed wording.",
      heard,
    });
    h.cases.saved(h.offer.directionId);
    await h.cases.handle({ op: "guide", inputId: h.inputId, affectedTaskIds: [] });
    expect(h.consumer.input(h.inputId)).toBeUndefined();
    expect(h.cases.offering(h.offer.cardId)).toBe(true);
    const write = directionTool(h, new Set());
    expect((await write(h.text)).text).toContain("Direction refused");
  });

  it("does not use a selected wake after the offer changes before saving", async () => {
    const h = await fixture();
    h.supervisor.cardActions.act(h.offer.cardId, h.offer.keepActionId, "chrome");
    const wake = h.inbox
      .allFor(FIRSTMATE_RECIPIENT)
      .find(
        (row) =>
          row.facts?.kind === "correction-review" &&
          row.facts.inputId === h.inputId &&
          row.facts.selected,
      );
    if (!wake) throw new Error("The selected correction wake is missing.");
    h.inbox.markDelivered([wake.id]);
    await h.cases.handle({
      op: "offer",
      inputId: h.inputId,
      projectId: h.offer.projectId,
      text: "Ask before adding any scope to future reviews.",
    });
    expect(
      h.cases.heardFor(new Set([wake.id]), {
        op: "add",
        id: h.offer.directionId,
        scope: h.offer.projectId,
        text: "Ask before adding any scope to future reviews.",
      }),
    ).toBeUndefined();
    expect(await h.cases.handle({ op: "recover", inputId: h.inputId })).toMatchObject({
      status: "choice-pending",
    });
    const write = directionTool(h, new Set([wake.id]));
    expect((await write(h.offer.text)).text).toContain("Direction refused");
    expect((await write("Ask before adding any scope to future reviews.")).text).toContain(
      "Direction refused",
    );
    expect(
      h.knowledge.directions.read({ id: h.offer.directionId.replace(/^d:/, "") }),
    ).toMatchObject({
      state: "missing",
    });
  });

  it("binds a written Keep to the offer displayed when it was sent", async () => {
    const h = await fixture();
    h.supervisor.cardActions.replyToCard(h.offer.cardId, "Keep the wording shown.", undefined, {
      id: "displayed-written-keep",
      offerId: h.offer.cardOfferId,
    });
    const written = h.cardStore
      .observations(h.offer.cardId)
      .findLast((entry) => h.cardStore.captainInput(entry.id) !== undefined);
    const messageId = h.supervisor.cards.thread(h.offer.cardId).messages.at(-1)?.id;
    if (!written || messageId === undefined) throw new Error("The written Keep is missing.");
    await h.cases.handle({
      op: "offer",
      inputId: h.inputId,
      projectId: h.offer.projectId,
      text: "Ask before adding any scope to future reviews.",
      reply: "I changed the proposed wording.",
      answersMessage: messageId,
    });
    expect(
      await h.cases.handle({ op: "recover", inputId: h.inputId, explicitSourceId: written.id }),
    ).toMatchObject({ status: "not-kept" });
    expect(h.consumer.input(h.inputId)?.offer?.text).toBe(h.text);
    expect(selectedHeard(h, h.offer)).toMatchObject({ from: "card", card: h.offer.cardId });
    const read = new Set(h.inbox.inFlight(FIRSTMATE_RECIPIENT).map((wake) => wake.id));
    const write = directionTool(h, read);
    expect((await write("Ask before adding any scope to future reviews.")).text).toContain(
      "Direction refused",
    );
    expect((await write(h.text)).text).not.toContain("Direction refused");
    expect(
      h.knowledge.directions.read({ id: h.offer.directionId.replace(/^d:/, "") }),
    ).toMatchObject({
      state: "ready",
      direction: { text: h.text, heard: { from: "card", card: h.offer.cardId } },
    });
  });

  it("rejects an older written source after the saved offer is script-resolved", async () => {
    const h = await fixture();
    h.supervisor.cardActions.replyToCard(h.offer.cardId, "Keep the original wording.", undefined, {
      id: "old-written-source",
      offerId: h.offer.cardOfferId,
    });
    const older = h.cardStore
      .observations(h.offer.cardId)
      .findLast((entry) => h.cardStore.captainInput(entry.id));
    const messageId = h.supervisor.cards.thread(h.offer.cardId).messages.at(-1)?.id;
    if (!older || messageId === undefined) throw new Error("The earlier source is missing.");
    await h.cases.handle({
      op: "offer",
      inputId: h.inputId,
      projectId: h.offer.projectId,
      text: "Ask before adding any scope to future reviews.",
      reply: "I changed the wording.",
      answersMessage: messageId,
    });
    const revised = h.consumer.input(h.inputId)?.offer;
    if (!revised?.cardOfferId) throw new Error("The revised offer is missing.");
    h.supervisor.cards.closeOut({ kind: "firstmate" }, "turn-end");
    h.supervisor.cardActions.replyToCard(h.offer.cardId, "Keep this revised wording.", undefined, {
      id: "new-written-source",
      offerId: revised.cardOfferId,
    });
    const written = h.cardStore
      .observations(h.offer.cardId)
      .findLast((entry) => h.cardStore.captainInput(entry.id));
    if (!written || written.id === older.id) throw new Error("The revised source is missing.");
    expect(
      await h.cases.handle({ op: "recover", inputId: h.inputId, explicitSourceId: written.id }),
    ).toMatchObject({ status: "not-kept" });
    const heard = selectedHeard(h, revised);
    const saved = h.knowledge.directions.change({
      op: "add",
      id: revised.directionId,
      scope: revised.projectId,
      text: revised.text,
      reason: "The captain kept the revised wording.",
      heard,
    });
    h.cases.saved(saved.direction.id);
    await expect(
      h.cases.handle({ op: "recover", inputId: h.inputId, explicitSourceId: older.id }),
    ).rejects.toThrow("actual captain-written request");
    expect(await h.cases.handle({ op: "recover", inputId: h.inputId })).toMatchObject({
      status: "kept",
    });
    expect(
      await h.cases.handle({ op: "guide", inputId: h.inputId, affectedTaskIds: [] }),
    ).toMatchObject({ status: "complete" });
  });

  it("repairs an unheard legacy save already marked saved before guidance", async () => {
    const h = await fixture();
    h.supervisor.cardActions.act(h.offer.cardId, h.offer.keepActionId, "chrome");
    const prior = h.knowledge.directions.change({
      op: "add",
      id: h.offer.directionId,
      scope: h.offer.projectId,
      text: h.text,
      reason: "The legacy save omitted its source.",
    });
    const input = h.consumer.input(h.inputId);
    if (!input?.offer) throw new Error("The pending legacy case is missing.");
    h.inbox.revise(h.inputId, {
      facts: { ...input, offer: { ...input.offer, savedRevision: prior.direction.revision } },
    });
    const selected = h.inbox
      .allFor(FIRSTMATE_RECIPIENT)
      .find(
        (row) =>
          row.facts?.kind === "correction-review" &&
          row.facts.inputId === h.inputId &&
          row.facts.selected,
      );
    if (!selected || !h.offer.cardOfferId) throw new Error("The selected wake is missing.");
    h.inbox.ack([selected.id]);
    h.inbox.recordOnce(input.source.key, `correction-save-retry:${h.offer.cardOfferId}`);
    h.inbox.enqueueWake(
      FIRSTMATE_RECIPIENT,
      {
        facts: { kind: "correction-review", inputId: h.inputId, source: input.source, saved: true },
        once: "correction-guidance",
      },
      "agent",
      input.source.key,
    );
    const wake = h.inbox
      .allFor(FIRSTMATE_RECIPIENT)
      .find(
        (row) =>
          row.facts?.kind === "correction-review" &&
          row.facts.inputId === h.inputId &&
          row.facts.saved,
      );
    if (!wake) throw new Error("The pending guidance wake is missing.");
    h.inbox.markDelivered([wake.id]);
    expect(await h.cases.handle({ op: "recover", inputId: h.inputId })).toMatchObject({
      status: "not-kept",
      expectedRevision: 1,
    });
    expect(
      h.inbox
        .allFor(FIRSTMATE_RECIPIENT)
        .filter(
          (row) =>
            row.facts?.kind === "correction-review" &&
            row.facts.inputId === h.inputId &&
            row.facts.selected,
        ),
    ).toEqual([]);
    const change = { op: "revise", id: h.offer.directionId, text: h.text, expectedRevision: 1 };
    expect(h.cases.heardFor(new Set(), change)).toBeUndefined();
    expect(
      h.cases.heardFor(new Set([wake.id]), { ...change, text: "Ask before every change." }),
    ).toBeUndefined();
    expect(
      h.cases.heardFor(new Set([wake.id]), { ...change, expectedRevision: 2 }),
    ).toBeUndefined();
    const heard = h.cases.heardFor(new Set([wake.id]), change);
    expect(heard).toMatchObject({ from: "card", card: h.offer.cardId });
    const repaired = h.knowledge.directions.change({
      op: "revise",
      id: h.offer.directionId,
      text: h.text,
      expectedRevision: 1,
      reason: "Restore the confirmed source.",
      heard,
    });
    h.cases.saved(repaired.direction.id);
    expect(h.consumer.input(h.inputId)?.offer?.savedRevision).toBe(2);
    expect(
      await h.cases.handle({ op: "guide", inputId: h.inputId, affectedTaskIds: [] }),
    ).toMatchObject({ status: "complete" });
    const read = h.knowledge.directions.read({ id: h.offer.directionId.replace(/^d:/, "") });
    expect(read).toMatchObject({
      state: "ready",
      direction: {
        revision: 2,
        history: [{ revision: 2, heard: { from: "card", card: h.offer.cardId } }, { revision: 1 }],
      },
    });
  });

  it("counts overlapping guidance and retry wakes once per confirmed legacy case", async () => {
    const h = await fixture();
    h.supervisor.cardActions.act(h.offer.cardId, h.offer.keepActionId, "chrome");
    const prior = h.knowledge.directions.change({
      op: "add",
      id: h.offer.directionId,
      scope: h.offer.projectId,
      text: h.text,
      reason: "The legacy save omitted its source.",
    });
    const input = h.consumer.input(h.inputId);
    if (!input?.offer) throw new Error("The pending legacy case is missing.");
    h.inbox.revise(h.inputId, {
      facts: { ...input, offer: { ...input.offer, savedRevision: prior.direction.revision } },
    });
    const original = h.inbox
      .allFor(FIRSTMATE_RECIPIENT)
      .find(
        (row) =>
          row.facts?.kind === "correction-review" &&
          row.facts.inputId === h.inputId &&
          row.facts.selected,
      );
    if (!original || !h.offer.cardOfferId) throw new Error("The selected wake is missing.");
    h.inbox.ack([original.id]);
    h.inbox.enqueueWake(
      FIRSTMATE_RECIPIENT,
      {
        facts: { kind: "correction-review", inputId: h.inputId, source: input.source, saved: true },
        once: "correction-guidance",
      },
      "agent",
      input.source.key,
    );
    h.cases.sweep();
    const wakes = h.inbox
      .allFor(FIRSTMATE_RECIPIENT)
      .filter(
        (row) =>
          row.facts?.kind === "correction-review" &&
          row.facts.inputId === h.inputId &&
          (row.facts.saved || row.facts.selected),
      );
    expect(wakes).toHaveLength(2);
    h.inbox.markDelivered(wakes.map((wake) => wake.id));
    const change = { op: "revise", id: h.offer.directionId, text: h.text, expectedRevision: 1 };
    expect(h.cases.heardFor(new Set(wakes.map((wake) => wake.id)), change)).toMatchObject({
      from: "card",
      card: h.offer.cardId,
    });
    const state = correctionState(
      { latestReply: h.text, preceding: [], unavailableContext: false },
      CORRECTION_EXCERPT_BYTE_LIMIT,
    );
    if (!state) throw new Error("The second correction does not fit.");
    h.consumer.enqueue(
      { key: "card:second-source", kind: "card", cardId: h.originalCard, at: 1001 },
      state,
    );
    await h.consumer.drain();
    const secondId = h.inbox.allFor(CORRECTION_CASES).find((row) => row.id !== h.inputId)?.id;
    if (secondId === undefined) throw new Error("The second correction is missing.");
    await h.cases.handle({
      op: "offer",
      inputId: secondId,
      projectId: h.offer.projectId,
      text: h.text,
      directionId: h.offer.directionId,
      expectedRevision: 1,
    });
    const second = h.consumer.input(secondId)?.offer;
    if (!second) throw new Error("The second offer is missing.");
    h.supervisor.cardActions.act(second.cardId, second.keepActionId, "chrome");
    const secondWake = h.inbox
      .allFor(FIRSTMATE_RECIPIENT)
      .find(
        (row) =>
          row.facts?.kind === "correction-review" &&
          row.facts.inputId === secondId &&
          row.facts.selected,
      );
    if (!secondWake) throw new Error("The second selected wake is missing.");
    h.inbox.markDelivered([secondWake.id]);
    expect(
      h.cases.heardFor(new Set([...wakes.map((wake) => wake.id), secondWake.id]), change),
    ).toBeUndefined();
  });

  it("rejects an earlier written source after a different offer is chosen", async () => {
    const h = await fixture();
    h.supervisor.cardActions.replyToCard(h.offer.cardId, "Keep the wording shown.", undefined, {
      id: "earlier-written-keep",
      offerId: h.offer.cardOfferId,
    });
    const written = h.cardStore
      .observations(h.offer.cardId)
      .findLast((entry) => h.cardStore.captainInput(entry.id));
    const messageId = h.supervisor.cards.thread(h.offer.cardId).messages.at(-1)?.id;
    if (!written || messageId === undefined) throw new Error("The written Keep is missing.");
    expect(
      await h.cases.handle({ op: "recover", inputId: h.inputId, explicitSourceId: written.id }),
    ).toMatchObject({ status: "not-kept" });
    await h.cases.handle({
      op: "offer",
      inputId: h.inputId,
      projectId: h.offer.projectId,
      text: "Ask before adding any scope to future reviews.",
      reply: "I changed the wording.",
      answersMessage: messageId,
    });
    const revised = h.consumer.input(h.inputId)?.offer;
    if (!revised?.cardOfferId) throw new Error("The revised offer is missing.");
    h.supervisor.cards.closeOut({ kind: "firstmate" }, "turn-end");
    h.supervisor.cardActions.act(h.offer.cardId, h.offer.keepActionId, "chrome", undefined, {
      id: "later-keep-choice",
      offerId: revised.cardOfferId,
    });
    expect(h.consumer.input(h.inputId)?.explicitSourceId).toBeUndefined();
    expect(await h.cases.handle({ op: "recover", inputId: h.inputId })).toMatchObject({
      status: "not-kept",
    });
    await expect(
      h.cases.handle({ op: "recover", inputId: h.inputId, explicitSourceId: written.id }),
    ).rejects.toThrow("actual captain-written request");
    expect(h.consumer.input(h.inputId)?.offer?.text).toBe(revised.text);
  });

  it("recovers a selected but unwritten offer after the inbox restart sweep", async () => {
    const h = await fixture();
    h.supervisor.cardActions.act(h.offer.cardId, h.offer.keepActionId, "chrome");
    expect(h.cases.pendingCard(h.offer.cardId)).toBe(true);
    expect(h.cases.pendingOffer(h.offer.cardId)).toBe(false);
    const wake = h.inbox
      .allFor(FIRSTMATE_RECIPIENT)
      .find(
        (row) =>
          row.facts?.kind === "correction-review" &&
          row.facts.inputId === h.inputId &&
          row.facts.selected,
      );
    if (!wake) throw new Error("The selected correction wake is missing.");
    h.inbox.markDelivered([wake.id]);
    h.inbox.resetInFlight();
    const restarted = new CorrectionCases(h.options);
    expect(await restarted.handle({ op: "recover", inputId: h.inputId })).toMatchObject({
      status: "not-kept",
    });
    h.inbox.markDelivered([wake.id]);
    const heard = restarted.heardFor(new Set([wake.id]), {
      op: "add",
      id: h.offer.directionId,
      text: h.offer.text,
      scope: h.offer.projectId,
    });
    expect(heard).toMatchObject({ from: "card", card: h.offer.cardId });
    const saved = h.knowledge.directions.change({
      op: "add",
      id: h.offer.directionId,
      text: h.offer.text,
      scope: h.offer.projectId,
      reason: "The captain kept the displayed instruction.",
      heard,
    });
    restarted.saved(saved.direction.id);
    expect(h.consumer.input(h.inputId)?.offer?.savedRevision).toBe(saved.direction.revision);
  });

  it("does not treat a card script's Keep as a captain confirmation", async () => {
    const h = await fixture();
    h.supervisor.cardActions.act(h.offer.cardId, h.offer.keepActionId, "frame");
    expect(await h.cases.handle({ op: "recover", inputId: h.inputId })).toMatchObject({
      status: "choice-pending",
    });
    const writes = h.inbox
      .allFor(FIRSTMATE_RECIPIENT)
      .filter(
        (row) =>
          row.facts?.kind === "correction-review" &&
          row.facts.inputId === h.inputId &&
          row.facts.selected,
      );
    expect(writes).toEqual([]);
    expect(
      h.knowledge.directions.read({ id: h.offer.directionId.replace(/^d:/, "") }),
    ).toMatchObject({
      state: "missing",
    });
  });

  it.each([
    {
      name: "another offer",
      submission: { id: "mismatch-keep-1", offerId: "another-displayed-offer" },
    },
    { name: "an unavailable offer", submission: { id: "unavailable-keep-1" } },
  ])("refuses a Keep whose display identifies $name", async ({ submission }) => {
    const h = await fixture();
    h.supervisor.cardActions.act(
      h.offer.cardId,
      h.offer.keepActionId,
      "chrome",
      undefined,
      submission,
    );
    const wake = h.inbox
      .allFor(FIRSTMATE_RECIPIENT)
      .find(
        (row) =>
          row.facts?.kind === "correction-review" &&
          row.facts.inputId === h.inputId &&
          row.facts.selected,
      );
    if (!wake) throw new Error("The selected correction wake is missing.");
    h.inbox.markDelivered([wake.id]);
    expect(
      h.cases.heardFor(new Set([wake.id]), {
        op: "add",
        id: h.offer.directionId,
        text: h.offer.text,
        scope: h.offer.projectId,
      }),
    ).toBeUndefined();
    expect(await h.cases.handle({ op: "recover", inputId: h.inputId })).toMatchObject({
      status: "choice-pending",
    });
  });

  it("recovers an exact previously saved unheard Keep without rewriting its history", async () => {
    const h = await fixture();
    h.supervisor.cardActions.act(h.offer.cardId, h.offer.keepActionId, "chrome");
    const earlier = h.knowledge.directions.change({
      op: "add",
      id: h.offer.directionId,
      scope: h.offer.projectId,
      text: h.offer.text,
      reason: "The prior save omitted its checked source.",
    });
    expect(await h.cases.handle({ op: "recover", inputId: h.inputId })).toMatchObject({
      status: "not-kept",
      expectedRevision: earlier.direction.revision,
    });
    const wake = h.inbox
      .allFor(FIRSTMATE_RECIPIENT)
      .find(
        (row) =>
          row.facts?.kind === "correction-review" &&
          row.facts.inputId === h.inputId &&
          row.facts.selected,
      );
    if (!wake) throw new Error("The selected correction wake is missing.");
    h.inbox.markDelivered([wake.id]);
    const heard = h.cases.heardFor(new Set([wake.id]), {
      op: "revise",
      id: h.offer.directionId,
      text: h.offer.text,
      expectedRevision: earlier.direction.revision,
    });
    expect(heard).toMatchObject({ from: "card", card: h.offer.cardId });
    const saved = h.knowledge.directions.change({
      op: "revise",
      id: h.offer.directionId,
      text: h.offer.text,
      expectedRevision: earlier.direction.revision,
      reason: "Restore the confirmed source.",
      heard,
    });
    h.cases.saved(saved.direction.id);
    expect(h.consumer.input(h.inputId)?.offer?.savedRevision).toBe(saved.direction.revision);
    const read = h.knowledge.directions.read({ id: saved.direction.id });
    expect(read).toMatchObject({
      state: "ready",
      direction: {
        history: [{ revision: 2, heard: { from: "card", card: h.offer.cardId } }, { revision: 1 }],
      },
    });
    if (read.state !== "ready") throw new Error("The recovered direction is missing.");
    expect(read.direction.history[1]?.heard).toBeUndefined();
  });

  it("never confirms a newer revision against an older replacement choice", async () => {
    const h = await fixture();
    const original = h.knowledge.directions.change({
      op: "add",
      text: "Review the original scope.",
      scope: h.offer.projectId,
      reason: "An existing project instruction.",
    });
    await h.cases.handle({
      op: "offer",
      inputId: h.inputId,
      projectId: h.offer.projectId,
      directionId: original.direction.id,
      expectedRevision: original.direction.revision,
      text: h.text,
    });
    h.supervisor.cards.closeOut({ kind: "firstmate" }, "turn-end");
    const offer = h.consumer.input(h.inputId)?.offer;
    if (!offer) throw new Error("The replacement proposal was not recorded.");
    h.supervisor.cardActions.act(offer.cardId, offer.keepActionId, "chrome");
    h.knowledge.directions.change({
      op: "revise",
      id: original.direction.id,
      expectedRevision: original.direction.revision,
      text: "A separately chosen newer instruction.",
      reason: "Another explicit change.",
    });
    expect(await h.cases.handle({ op: "recover", inputId: h.inputId })).toMatchObject({
      status: "not-kept",
    });
    expect(h.tasks.capture.openCardTaskFor(offer.cardId)).toBeDefined();
    expect(() =>
      h.knowledge.directions.change({
        op: "revise",
        id: original.direction.id,
        expectedRevision: original.direction.revision,
        text: h.text,
        reason: "Retry the old choice.",
      }),
    ).toThrow();
    expect(h.cardStore.messages(h.originalCard)).toEqual([]);
  });

  it("queues saved wording once only for declared active workers in that project", async () => {
    const h = await fixture();
    const project = h.repos.ensurePersonal(h.paths.fleetDir);
    h.projects.push({ id: project.id, name: project.name, path: h.paths.fleetDir });
    const worker = await h.supervisor.intake.commission({
      title: "An active review",
      intent: intentOf("Review the current project scope."),
      repoId: project.id,
    });
    await vi.waitFor(() => expect(h.crewmate.promptCalls).toHaveLength(1));
    await h.cases.handle({ op: "offer", inputId: h.inputId, projectId: project.id, text: h.text });
    h.supervisor.cards.closeOut({ kind: "firstmate" }, "turn-end");
    const offer = h.consumer.input(h.inputId)?.offer;
    if (!offer) throw new Error("The live worker's project offer was not recorded.");
    seedTask(h.tasks, {
      id: "other-project-work",
      title: "Review another project",
      status: "running",
      repoId: "another-project",
    });
    seedTask(h.tasks, {
      id: "unstarted-project-work",
      title: "An unstarted review",
      status: "queued",
      startPolicy: "on-request",
      repoId: offer.projectId,
    });
    h.supervisor.cardActions.act(offer.cardId, offer.keepActionId, "chrome");
    const saved = h.knowledge.directions.change({
      op: "add",
      id: offer.directionId,
      scope: offer.projectId,
      text: offer.text,
      reason: "The captain kept the displayed project instruction.",
      heard: selectedHeard(h, offer),
    });
    h.cases.saved(offer.directionId);
    expect(
      await h.cases.handle({
        op: "guide",
        inputId: h.inputId,
        affectedTaskIds: [
          worker.taskId,
          worker.taskId,
          "other-project-work",
          "unstarted-project-work",
        ],
      }),
    ).toEqual({ status: "complete", told: [worker.taskId] });
    await vi.waitFor(() => expect(h.crewmate.steers).toHaveLength(1));
    expect(h.crewmate.steers[0]?.text).toContain(h.text);
    expect(
      h.inbox.woken(
        worker.taskId,
        `kept-direction:${offer.directionId}:${saved.direction.revision}`,
      ),
    ).toBe(true);
    expect(h.inbox.allFor("other-project-work")).toEqual([]);
    expect(h.inbox.allFor("unstarted-project-work")).toEqual([]);
    expect(
      await h.cases.handle({ op: "guide", inputId: h.inputId, affectedTaskIds: [worker.taskId] }),
    ).toMatchObject({ status: "handled" });
    expect(h.crewmate.steers).toHaveLength(1);
  });

  it("requires an affected-work declaration and refuses stale saved wording", async () => {
    const h = await fixture();
    h.supervisor.cardActions.act(h.offer.cardId, h.offer.keepActionId, "chrome");
    const saved = h.knowledge.directions.change({
      op: "add",
      id: h.offer.directionId,
      scope: h.offer.projectId,
      text: h.offer.text,
      reason: "The captain kept this exact wording.",
      heard: selectedHeard(h, h.offer),
    });
    h.cases.saved(h.offer.directionId);
    await expect(h.cases.handle({ op: "guide", inputId: h.inputId })).rejects.toThrow(
      "Declare affected",
    );
    h.knowledge.directions.change({
      op: "revise",
      id: h.offer.directionId,
      expectedRevision: saved.direction.revision,
      text: "A separately approved instruction.",
      reason: "The captain changed this instruction.",
    });
    await expect(
      h.cases.handle({ op: "guide", inputId: h.inputId, affectedTaskIds: ["original-work"] }),
    ).rejects.toThrow("changed after saving");
    expect(
      h.inbox.allFor("original-work").filter((row) => row.facts?.kind === "kept-project-direction"),
    ).toEqual([]);
    expect(h.consumer.input(h.inputId)).toBeDefined();
    expect(await h.cases.handle({ op: "ignore", inputId: h.inputId })).toEqual({
      status: "ignored",
    });
    expect(h.consumer.input(h.inputId)).toBeUndefined();
  });

  it("withdraws an unchosen offer when its target project is removed, without changing the original work", async () => {
    const h = await fixture();
    h.projects.splice(0);
    h.cases.sweep();
    expect(h.supervisor.cards.has(h.offer.cardId)).toBe(false);
    expect(h.consumer.input(h.inputId)).toBeUndefined();
    expect(h.tasks.capture.openCardTaskFor(h.offer.cardId)).toBeUndefined();
    expect(h.tasks.get("original-work")).toMatchObject({
      status: h.before?.status,
      gate: h.before?.gate,
    });
    expect(h.cardStore.messages(h.originalCard)).toEqual([]);
  });

  it("does not claim saving after the target project disappears", async () => {
    const h = await fixture();
    h.supervisor.cardActions.act(h.offer.cardId, h.offer.keepActionId, "chrome");
    h.projects.splice(0);
    expect(await h.cases.handle({ op: "recover", inputId: h.inputId })).toMatchObject({
      status: "not-kept",
    });
    expect(h.tasks.capture.openCardTaskFor(h.offer.cardId)).toBeDefined();
    expect(h.cardStore.messages(h.originalCard)).toEqual([]);
  });
  it("asks once more after a turn ends without the save, then lets the first mate say why", async () => {
    // Intent: review findings - a failed save after Keep was never asked about
    // again, and then a retry on a clock had no end; the captain is told why.
    const h = await fixture();
    h.supervisor.cardActions.act(h.offer.cardId, h.offer.keepActionId, "chrome");
    const selected = () =>
      h.inbox
        .allFor(FIRSTMATE_RECIPIENT)
        .filter((row) => row.facts?.kind === "correction-review" && row.facts.selected === true);
    const first = selected();
    expect(first).toHaveLength(1);
    expect(first[0]?.facts).not.toHaveProperty("retry");
    h.cases.sweep();
    expect(selected()).toEqual(first);
    // The first mate's turn handled the ask, and its save did not land.
    h.inbox.ack(first.map((row) => row.id));
    h.cases.sweep();
    h.cases.sweep();
    const retry = selected();
    expect(retry).toHaveLength(1);
    expect(retry[0]?.facts).toMatchObject({ inputId: h.inputId, selected: true, retry: true });
    // Its turn ended without the save too: the app asks no more, however long it waits.
    h.inbox.ack(retry.map((row) => row.id));
    vi.setSystemTime(Date.now() + INBOX_DEDUPE_WINDOW_MS + 1);
    h.cases.sweep();
    expect(selected()).toEqual([]);
    expect(h.tasks.capture.openCardTaskFor(h.offer.cardId)).toBeDefined();
    await expect(h.cases.handle({ op: "ignore", inputId: h.inputId })).rejects.toThrow(
      "pending saving",
    );
    const why = "I could not save this instruction: the project's directions were unavailable.";
    const operation = h.tasks.capture.openCardTaskFor(h.offer.cardId);
    expect(await h.cases.handle({ op: "ignore", inputId: h.inputId, reply: why })).toEqual({
      status: "ignored",
    });
    // The captain's Keep took the offer card off the stack, so they read the
    // reason on the card they replied on, which is still shown, and in the feed.
    expect(h.supervisor.cards.has(h.offer.cardId)).toBe(false);
    expect(h.supervisor.cards.has(h.originalCard)).toBe(true);
    expect(h.cardStore.messages(h.originalCard).at(-1)?.text).toBe(why);
    expect(
      recentFeed(h.tasks, new ActivityStore(h.db), 200).filter(
        (line) => line.taskKey === operation?.key,
      ),
    ).toEqual([expect.objectContaining({ text: why })]);
    expect(h.consumer.input(h.inputId)).toBeUndefined();
    expect(h.tasks.capture.openCardTaskFor(h.offer.cardId)).toBeUndefined();
  });

  it("does not ask again when a different revision landed after the Keep", async () => {
    // Intent: review finding - only a save that has not landed is asked about
    // again; another wording needs the first mate's new offer instead.
    const h = await fixture();
    h.supervisor.cardActions.act(h.offer.cardId, h.offer.keepActionId, "chrome");
    const selected = () =>
      h.inbox
        .allFor(FIRSTMATE_RECIPIENT)
        .filter((row) => row.facts?.kind === "correction-review" && row.facts.selected === true);
    h.inbox.ack(selected().map((row) => row.id));
    h.knowledge.directions.change({
      op: "add",
      id: h.offer.directionId,
      scope: h.offer.projectId,
      text: "A different instruction someone saved meanwhile.",
      reason: "Another explicit change.",
    });
    h.cases.sweep();
    expect(selected()).toEqual([]);
  });

  it("ends the case when Keep is chosen on wording no offer recorded", async () => {
    // Intent: review finding - a Keep on a card the first mate revised outside
    // the offer was retained with nothing queued, pending forever.
    const h = await fixture();
    const shown = h.supervisor.cards.shown(h.offer.cardId);
    if (!shown) throw new Error("The offer is not shown.");
    h.supervisor.cards.addFirstmateCard({
      id: h.offer.cardId,
      title: shown.title,
      body: "<p>Keep a reworded instruction that no offer recorded?</p>",
      actions: shown.actions,
    });
    h.supervisor.cards.closeOut({ kind: "firstmate" }, "turn-end");
    expect(h.supervisor.cards.shown(h.offer.cardId)?.offerId).not.toBe(
      h.consumer.input(h.inputId)?.offer?.cardOfferId,
    );
    h.supervisor.cardActions.act(h.offer.cardId, h.offer.keepActionId, "chrome");
    expect(h.consumer.input(h.inputId)).toBeUndefined();
    expect(h.tasks.capture.openCardTaskFor(h.offer.cardId)).toBeUndefined();
    expect(
      h.inbox.allFor(FIRSTMATE_RECIPIENT).filter((row) => row.facts?.kind === "correction-review"),
    ).toEqual([]);
    expect(h.tasks.get("original-work")?.gate).toEqual(h.before?.gate);
  });

  it("does not check a reply on the open offer's own card as a new correction", async () => {
    // Intent: review finding - wording replies on the offer card were sent to
    // a paid reply check and could open a second offer for the same instruction.
    const h = await fixture();
    const enqueue = vi.fn();
    const sources = new CorrectionSources({
      cards: h.cardStore,
      consumer: { enqueue },
      allowed: () => true,
      offerCard: (id) => h.cases.pendingOffer(id),
      task: (id) => h.tasks.get(id),
      project: () => undefined,
    });
    const stop = h.cardStore.onCaptainInteraction((id) => {
      const input = h.cardStore.captainInput(id);
      if (input) sources.card(input);
    });
    cleanup.push(stop);
    h.supervisor.cardActions.replyToCard(
      h.offer.cardId,
      "Use this wording instead: ask before adding scope in every review.",
    );
    expect(enqueue).not.toHaveBeenCalled();
    h.supervisor.cardActions.replyToCard(
      h.originalCard,
      "From now on, ask before changing the plan.",
    );
    expect(enqueue).toHaveBeenCalledTimes(1);
    if (!h.offer.cardOfferId) throw new Error("The displayed offer is missing.");
    h.supervisor.cards.seen(h.offer.cardId, h.offer.cardOfferId);
    await h.cases.handle({ op: "ignore", inputId: h.inputId });
    h.supervisor.cardActions.replyToCard(
      h.offer.cardId,
      "For future reviews, ask before changing scope.",
    );
    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(h.cases.offering(h.offer.cardId)).toBe(true);
    expect(h.cases.pendingCard(h.offer.cardId)).toBe(false);
  });

  it("purges every pending check, case and ask with the captain's words", async () => {
    // Intent: review finding - the Settings purge left reply-check cases,
    // keyed by their source rather than a task, holding the captain's words.
    const h = await fixture();
    h.supervisor.cardActions.replyToCard(h.offer.cardId, "Keep it, but for this project only.");
    h.supervisor.cardActions.act(h.offer.cardId, h.offer.keepActionId, "chrome");
    expect(h.cardStore.observations(h.offer.cardId)).not.toEqual([]);
    const state = correctionState(
      { latestReply: "Always ask first.", preceding: [], unavailableContext: false },
      CORRECTION_EXCERPT_BYTE_LIMIT,
    );
    if (!state) throw new Error("The second source must fit.");
    h.consumer.enqueue(
      { key: "card:second-input", kind: "card", cardId: h.originalCard, at: 1_000 },
      state,
    );
    h.cases.purge();
    expect(h.inbox.allFor(CORRECTION_QUESTIONS)).toEqual([]);
    expect(h.inbox.allFor(CORRECTION_CASES)).toEqual([]);
    expect(
      h.inbox.allFor(FIRSTMATE_RECIPIENT).filter((row) => row.facts?.kind === "correction-review"),
    ).toEqual([]);
    expect(h.cardStore.observations(h.offer.cardId)).toEqual([]);
    h.cases.sweep();
    await h.consumer.drain();
    expect(h.inbox.allFor(CORRECTION_CASES)).toEqual([]);
  });
});
