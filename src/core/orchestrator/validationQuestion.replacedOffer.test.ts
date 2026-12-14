import type { Card, CardObservation } from "@shared/cards";
import type { LiveValidation, ValidationPermission } from "@shared/liveValidation";
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
} from "../../../tests/helpers/crewHarness";
import { noSurfaceProof } from "../../../tests/helpers/liveValidation";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { EmittedCardInput } from "../session/tools";
import type { TaskRecord } from "../storage/taskRecords";
import { decideValidation, recordValidation } from "../tasks/liveValidation";
import type { TaskService } from "../tasks/taskService";
import { seedProject } from "../workspace/seedProject";
import { cardConsents } from "./automaticChoice";
import { CardEvidence } from "./cardEvidence";
import {
  firstmateGapQuestion,
  refuseValidationBinding,
  retiredQuestionOffer,
  shownValidationRows,
  stackAsks,
  validationRequestStrip,
} from "./validationQuestion";
import { retireCheckQuestions } from "./validationQuestionRetire";

fakeCrewTimersEachTest();

/**
 * "One decision is one card offer" (docs/delivery-rigor.md): a card's ask is
 * the exact offer it shows, wherever the host decides whether a validation
 * request is live. An ask left on an offer the card replaced lives on no
 * card - it holds no controls, no consent and no other request's place - and
 * a revision that asks about other requests, or another task's same-id
 * request, must stand as a new offer even when every shown word repeats.
 */

const HEAD = "a".repeat(40);
const ctx = { head: HEAD, deviceId: null, at: 1 };

const scenario = {
  id: "claude-run",
  source: "The captain's brief for the change.",
  importance: "required" as const,
  action: "Run one turn on Claude and read its reply.",
  expected: "The reply arrives on the card.",
  adverse: "A refused turn stays a turn_failed event.",
  environment: "The real desktop app on this Mac.",
  signal: "The kept turn's reply text.",
  boundary: "The person's own Claude subscription.",
};

const askedCheck = (id: string): ValidationPermission => ({
  request: { kind: "check", id, head: HEAD, scenario: scenario.id },
  scenario,
  state: "requested",
  at: 1,
});

describe("a replaced card offer", () => {
  it("asks as a new offer when the requests or the owning task differ, words repeating or not", () => {
    // The shown offer's fingerprint hashes this body, and request ids are
    // task-local, so the bound requests and their owning task ride the body:
    // without them, a re-ask or a card re-pointed at another task would mint
    // no new offer and the post-write binder would read the old ask's place.
    const first = validationRequestStrip([askedCheck("claude-first")], "Accept", "task-a");
    const second = validationRequestStrip([askedCheck("claude-next")], "Accept", "task-a");
    expect(first).toContain('data-inf-validation="task:task-a claude-first"');
    expect(second).toContain('data-inf-validation="task:task-a claude-next"');
    expect(first).not.toBe(second);
    const otherTask = validationRequestStrip([askedCheck("claude-first")], "Accept", "task-b");
    expect(otherTask).not.toBe(first);
  });

  it("reads a checklist's rows off the host's own drawing, author markup beside them or not", () => {
    // The checklist stays tick-only on the rows the host drew as checkbox
    // rows: an author stamp is no row source, even written first, so a
    // crafted attribute cannot narrow a shown two-row approval to one.
    const drawn = validationRequestStrip(
      [askedCheck("gap-one"), askedCheck("gap-two")],
      "Accept",
      "task-a",
    );
    const crafted = `<p data-inf-validation="task:task-a gap-one">Note.</p>${drawn}`;
    expect(shownValidationRows(crafted)).toEqual(["gap-one", "gap-two"]);
    // A card that showed no checklist draws no rows.
    expect(shownValidationRows("<p>Any other card.</p>")).toBeUndefined();
  });

  it("leaves no live ask on the card that shows its replacement, and keeps a staged one reserved", () => {
    const card = {
      id: "ask",
      taskId: "task-1",
      offerId: "offer-v2",
      actions: [{ id: "accept", label: "Accept" }],
    } as unknown as Card;
    const asks = stackAsks({
      get: (id) => (id === card.id ? card : undefined),
      shown: () => undefined,
    });
    expect(asks("ask", "accept", "offer-v2")).toBe(true);
    expect(asks("ask", "accept", "offer-v1")).toBe(false);
    // Saved and not yet shown is reserved, not live: the captain answers the
    // offer they see, while the staged ask keeps its place until it is shown.
    const shownOld = { ...card, offerId: "offer-v1" };
    const staged = stackAsks({
      get: () => card,
      shown: () => shownOld,
    });
    expect(staged("ask", "accept", "offer-v1")).toBe(true);
    expect(staged("ask", "accept", "offer-v2")).toBe(true);
  });

  it("keeps the buttons of a card that shows another question, and strips only its own offer", () => {
    const retired = (offer: string) => [
      { request: "claude-ask", scenario: scenario.id, card: { id: "ask", offer }, changed: [] },
    ];
    const store = (offerId: string) => {
      const put: Card[] = [];
      return {
        store: put,
        cards: {
          get: (id: string) =>
            id === "ask"
              ? ({
                  id: "ask",
                  taskId: "task-1",
                  offerId,
                  actions: [{ id: "accept", label: "Accept" }],
                  body: "<p>Run one turn on Claude.</p>",
                } as unknown as Card)
              : undefined,
          put: (card: Card) => void put.push(card),
        },
      };
    };
    const revised = store("offer-v2");
    const keptReceipt = retireCheckQuestions(retired("offer-v1"), "task-1", revised.cards);
    expect(revised.store).toEqual([]);
    expect(keptReceipt).toContain("claude-ask");
    expect(keptReceipt).not.toContain("removed the buttons");
    const bound = store("offer-v1");
    const strippedReceipt = retireCheckQuestions(retired("offer-v1"), "task-1", bound.cards);
    expect(bound.store).toHaveLength(1);
    expect(bound.store[0]?.actions).toEqual([]);
    expect(strippedReceipt).toContain("removed the buttons");
  });

  it("re-points a first-mate card at another task's same-id request as a fresh stamped offer", () => {
    // One task's gap request id means nothing to another task, so a card
    // re-pointed from one to the other must not keep the offer the first was
    // approved on: the stamp's offer identity carries the owner.
    const state = plannedGapState();
    const firstmateBody = (taskId: string) => {
      const asked = firstmateGapQuestion(
        fakeTasks(taskId, state),
        {
          id: "gaps",
          taskId,
          body: "<p>One check could not run here.</p>",
          actions: [{ id: "accept", label: "Accept", default: true }],
          validationDecision: { request: "gap-check", action: "accept" },
        } as unknown as EmittedCardInput,
        1,
        () => false,
        () => [],
      );
      if (!asked) throw new Error("A first mate's own card asks its standing gap.");
      return asked.body;
    };
    const bodyA = firstmateBody("task-a");
    const bodyB = firstmateBody("task-b");
    expect(bodyA).toContain('data-inf-validation="task:task-a gap-check"');
    expect(bodyA.replace("task:task-a", "task:task-b")).toBe(bodyB);
    const stamp = (previousBody: string, nextBody: string) => {
      const previous = {
        id: "card-fm-gaps",
        taskId: "task-a",
        author: "firstmate",
        title: "One check needs an answer",
        meta: "One check needs an answer",
        body: previousBody,
        actions: [{ id: "accept", label: "Accept", default: true }],
        lifecycleId: "life-1",
        offerId: "offer-1",
      } as unknown as Card;
      const evidence = new CardEvidence(
        {
          now: () => 1,
          cardStore: { get: () => undefined },
          build: undefined,
        } as unknown as ConstructorParameters<typeof CardEvidence>[0],
        new Map([["card-fm-gaps", previous]]),
      );
      return evidence.stamp({ ...previous, body: nextBody });
    };
    // The same owner and words keep the offer; the other task's same-id
    // request, shown with every word repeated, does not.
    expect(stamp(bodyA, bodyA)).toMatchObject({ offer: false, card: { offerId: "offer-1" } });
    const rePointed = stamp(bodyA, bodyB);
    expect(rePointed.offer).toBe(true);
    expect(rePointed.card.offerId).not.toBe("offer-1");
  });
});

function plannedGapState(): LiveValidation {
  let state = recordValidation(
    undefined,
    {
      kind: "plan",
      previousRevision: 0,
      reason: "The captain asked for a turn on Claude.",
      scenarios: [scenario],
    },
    ctx,
  );
  state = recordValidation(
    state,
    {
      kind: "request",
      request: {
        kind: "gap",
        id: "gap-check",
        head: HEAD,
        scenario: scenario.id,
        planned: true,
        missingCapability: scenario.boundary,
        reason: "The subscription cannot be reached from this computer.",
        alternatives: [{ attempted: "A hermetic stand-in", result: "It cannot reach it." }],
        remedies: ["Run it where the subscription is signed in."],
      },
    },
    ctx,
  );
  return state;
}

function fakeTasks(taskId: string, state: LiveValidation): Pick<TaskService, "get" | "delivery"> {
  const record = {
    status: "active",
    deviceId: null,
    delivery: { liveValidation: state, validationHead: HEAD },
  };
  return {
    get: (id: string) => (id === taskId ? record : undefined),
    delivery: { recordLiveValidation: () => {} },
  } as unknown as Pick<TaskService, "get" | "delivery">;
}

describe("a card between its shown and saved offers", () => {
  const asking = (offer: string): ValidationPermission => ({
    ...askedCheck("claude-ask"),
    decision: { card: "ask", offer, action: "accept" },
  });
  const delivery = (permission: ValidationPermission) =>
    ({
      liveValidation: { permissions: [permission] },
    }) as unknown as TaskRecord["delivery"];

  it("holds consent for the captain's click while either offer asks", () => {
    expect(
      cardConsents(delivery(asking("offer-v2")), { id: "ask", offerId: "offer-v2" })
        .validationDecision,
    ).toBe(true);
    // A re-ask saved behind the shown question holds the card the captain
    // sees, so no reply settles the consent that offer visibly asks.
    expect(
      cardConsents(
        delivery(asking("offer-v1")),
        { id: "ask", offerId: "offer-v2" },
        { card: { offerId: "offer-v1" } },
      ).validationDecision,
    ).toBe(true);
    // An ask left on an offer both have replaced answers nowhere.
    expect(
      cardConsents(
        delivery(asking("offer-v1")),
        { id: "ask", offerId: "offer-v2" },
        { card: { offerId: "offer-v3" } },
      ).validationDecision,
    ).toBe(false);
  });

  it("holds each offer's consent on the task that offer's own revision carried", () => {
    // A first mate's revision can move the card to another task while the
    // earlier offer is still what the captain sees, and that offer's ask
    // lives on the task it was asked on: the moved card's own record knows
    // nothing of it, so reading both offers there misses the pending
    // question.
    const moved: TaskRecord["delivery"] = {
      liveValidation: { permissions: [] },
    } as unknown as TaskRecord["delivery"];
    expect(
      cardConsents(
        moved,
        { id: "ask", offerId: "offer-v2" },
        {
          card: { offerId: "offer-v1" },
          delivery: delivery(asking("offer-v1")),
        },
      ).validationDecision,
    ).toBe(true);
  });

  it("reads its host retirement from the offer history, measured pictures or not", () => {
    // The retirement note is the offer the captain's closing interaction
    // named, stored by the host with the question's buttons taken off; a
    // dismissed note renews the question it followed. The closing row
    // measures a note's pictures, so shown words are no key to what the
    // host retired - only these facts are.
    expect(
      retiredQuestionOffer([
        offerSighting("offer-a", "emitted", true),
        offerSighting("offer-note", "put", false),
        dismissal("offer-note"),
      ]),
    ).toBe("offer-a");
    // A note card asked nothing: no question stands before its first offer.
    expect(
      retiredQuestionOffer([offerSighting("offer-note", "put", false), dismissal("offer-note")]),
    ).toBeUndefined();
    // The author's own quiet note is no retirement.
    expect(
      retiredQuestionOffer([
        offerSighting("offer-a", "emitted", true),
        offerSighting("offer-note", "emitted", false),
        dismissal("offer-note"),
      ]),
    ).toBeUndefined();
    // A newer question saved behind the shown note changes nothing: Got it
    // records the note that was displayed, and that note renews.
    expect(
      retiredQuestionOffer([
        offerSighting("offer-a", "emitted", true),
        offerSighting("offer-note", "put", false),
        offerSighting("offer-again", "emitted", true),
        dismissal("offer-note"),
      ]),
    ).toBe("offer-a");
    // A card dismissed on the newer question itself closed no retirement
    // note: its own click was the answer to a live ask.
    expect(
      retiredQuestionOffer([
        offerSighting("offer-a", "emitted", true),
        offerSighting("offer-note", "put", false),
        offerSighting("offer-again", "emitted", true),
        dismissal("offer-again"),
      ]),
    ).toBeUndefined();
  });
});

function dismissal(closedOffer: string): CardObservation {
  return {
    seq: 2,
    id: `act-${closedOffer}`,
    kind: "action",
    cardId: "ask",
    lifecycleId: "life-1",
    taskId: "task-1",
    schemaVersion: 1,
    captureVersion: 1,
    recordedAt: 2,
    actor: "captain",
    source: "chrome",
    offerId: closedOffer,
    interactionId: `i-${closedOffer}`,
    messageId: null,
    build: null,
    payload: {
      actionId: "close",
      recognized: true,
      label: "Got it",
      closes: true,
      keepsOpen: false,
      effect: null,
      display: { fidelity: "matched" },
      interactionSource: "shell",
    },
  } as unknown as CardObservation;
}

function offerSighting(
  id: string,
  basis: "emitted" | "put",
  withButtons: boolean,
): CardObservation {
  return {
    seq: 1,
    id,
    kind: "offer",
    cardId: "ask",
    lifecycleId: "life-1",
    taskId: "task-1",
    schemaVersion: 1,
    captureVersion: 1,
    recordedAt: 1,
    actor: "host",
    source: "host",
    offerId: id,
    interactionId: null,
    messageId: null,
    build: null,
    payload: {
      basis,
      fingerprint: "0".repeat(64),
      author: "crewmate",
      title: "Run one turn on Claude.",
      meta: "Run one turn on Claude.",
      body: withButtons
        ? "<p>Run one turn on Claude.</p>"
        : `<p>This question changed, so I accepted no answer.</p><p><img src="proof.png" alt="the run" width="2560" height="1600"></p>`,
      actions: withButtons ? [{ id: "accept", label: "Accept" }] : [],
    },
  } as unknown as CardObservation;
}

describe("a card standing with its shown question", () => {
  const card = { actions: [{ id: "accept" }], body: "<p>Asked about the current facts.</p>" };
  const gapAsk = (): ValidationPermission => ({
    request: {
      kind: "gap",
      id: "gap-new",
      head: HEAD,
      scenario: scenario.id,
      planned: true,
      missingCapability: "A forge sign-in this computer cannot reach",
      reason: "The comment cannot be posted from here.",
      alternatives: [{ attempted: "A hermetic stand-in", result: "It cannot post." }],
      remedies: ["Post it from a signed-in computer."],
    },
    scenario,
    state: "requested",
    at: 5,
  });
  const shown = { id: "ask", asks: () => true, owns: () => false };
  /** The lifecycle fixture's cleared version, with the effect asked on card `ask`. */
  const effectState = (cleared: boolean, askedHead = HEAD): LiveValidation => {
    const state = noSurfaceProof(askedHead);
    return {
      ...state,
      scenarios: [scenario],
      reviews: state.reviews.map((entry) => ({
        ...entry,
        effects: cleared ? ["post-release-comment"] : [],
      })),
      permissions: [
        {
          request: {
            kind: "effect",
            id: "post-release-comment",
            head: askedHead,
            scenario: scenario.id,
            action: "Post one comment on the change's pull request.",
            destination: "The change's pull request on the forge.",
            audience: "Everyone watching the pull request.",
            visibility: "others",
            persistent: true,
            purpose: "Tell the people watching what shipped.",
            lastingEffects: "One public comment that cannot be unwritten.",
            cleanup: "None: the comment stays where it was posted.",
            access: "The project's forge with the person's sign-in.",
            preChange: false,
            prerequisitePublication: false,
          },
          scenario,
          state: "requested",
          at: 4,
          decision: { card: "ask", offer: "offer-1", action: "accept" },
        },
      ],
    };
  };

  it("stands with a clearable effect, and frees the card once the click could land nothing", () => {
    // The guard's liveness is the binder's acceptance: while the shown
    // effect's yes would land, its card holds one question.
    expect(() =>
      refuseValidationBinding(card, { request: "gap-new", action: "accept" }, [gapAsk()], shown, {
        state: effectState(true),
        head: HEAD,
      }),
    ).toThrow("still asks post-release-comment");
    // The review no longer clears the effect: `decideValidation` would
    // refuse its click, so this ask answers nothing and a cleared
    // replacement stands in its place.
    expect(() =>
      refuseValidationBinding(card, { request: "gap-new", action: "accept" }, [gapAsk()], shown, {
        state: effectState(false),
        head: HEAD,
      }),
    ).not.toThrow();
    // The version it was asked at is gone: the same.
    expect(() =>
      refuseValidationBinding(card, { request: "gap-new", action: "accept" }, [gapAsk()], shown, {
        state: effectState(true, "b".repeat(40)),
        head: HEAD,
      }),
    ).not.toThrow();
    // Its scenario moved: the click would be refused as stale, so it is
    // replaced, not kept.
    const moved = effectState(true);
    moved.scenarios = [{ ...scenario, action: "Post two comments on the change's pull request." }];
    expect(() =>
      refuseValidationBinding(card, { request: "gap-new", action: "accept" }, [gapAsk()], shown, {
        state: moved,
        head: HEAD,
      }),
    ).not.toThrow();
  });

  it("refuses to point a stable card at another task while the first task's gap still stands", () => {
    // Request ids are task-local, so task B's same-id gap is not the
    // question this card shows: binding it here and answering would close
    // task A's standing ask unheard.
    const asked = plannedGapState();
    const stateA: LiveValidation = {
      ...asked,
      permissions: asked.permissions.map((permission) => ({
        ...permission,
        decision: { card: "card-fm-gaps", action: "accept", offer: "offer-1" },
      })),
    };
    const records = { "task-a": stateA, "task-b": plannedGapState() };
    const tasks = {
      get: (id: string) =>
        records[id as keyof typeof records]
          ? {
              status: "active",
              deviceId: null,
              delivery: {
                liveValidation: records[id as keyof typeof records],
                validationHead: HEAD,
              },
            }
          : undefined,
      delivery: { recordLiveValidation: () => {} },
    } as unknown as Pick<TaskService, "get" | "delivery">;
    const emit = (taskId: string) =>
      firstmateGapQuestion(
        tasks,
        {
          id: "gaps",
          taskId,
          body: "<p>One check could not run here.</p>",
          actions: [{ id: "accept", label: "Accept", default: true }],
          validationDecision: { request: "gap-check", action: "accept" },
        } as unknown as EmittedCardInput,
        1,
        (cardId, action, offer) =>
          cardId === "card-fm-gaps" && action === "accept" && offer === "offer-1",
        // The card's owning tasks, read as the first mate's emitter reads them.
        (cardId) => (cardId === "card-fm-gaps" ? ["task-a"] : []),
      );
    expect(() => emit("task-b")).toThrow("on the task it belongs to now");
    // The same card may still re-ask its own task's standing gap.
    expect(() => emit("task-a")).not.toThrow();
    // Answered, the gap no longer asks, and the re-point is taken as a
    // fresh stamped offer of the other task's question.
    const answered = decideValidation(stateA, {
      card: "card-fm-gaps",
      offer: "offer-1",
      action: "accept",
      label: "Accept",
      at: 2,
      head: HEAD,
    });
    records["task-a"] = answered;
    expect(emit("task-b")?.body).toContain('data-inf-validation="task:task-b gap-check"');
  });

  it("judges every task whose offers a reply-held card carries, not the shown one's", async () => {
    // Reading only the displayed offer's owner misses the live gap on the
    // saved offer. Exercise the emitter that supplies those owners.
    const crewmate = fakeCrewmate();
    const h = setup(crewmate);
    seedProject(h.db, {
      id: "retarget",
      name: "retarget",
      path: scratchDir("infinitary-retarget-"),
      origin: "https://github.com/octo/retarget.git",
      delivery: "direct-pr",
    });
    vi.mocked(h.workspace.branchHead).mockResolvedValue(HEAD);
    // One builder per task: each records the same-shaped gap under the
    // task-local id every card here asks about.
    const recordsGap = async (n: number) => {
      const { taskId } = await h.supervisor.intake.commission({
        title: `Hold the live turn ${n}`,
        intent: intentOf(`hold the live turn ${n}`),
        repoId: "retarget",
      });
      await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(n));
      const report = h.specs[n - 1]?.onReport;
      if (!report) throw new Error("the builder's report is not bound");
      await report("The check.", undefined, {
        validation: {
          kind: "plan",
          previousRevision: 0,
          reason: "Prove one turn on the real model.",
          scenarios: [scenario],
        },
      });
      await report("None could run.", undefined, {
        validation: {
          kind: "run",
          id: `hold-${n}`,
          head: HEAD,
          scenarioRevision: 1,
          completion: "complete",
          verdict: "inconclusive",
          reason: "The subscription cannot be reached from this computer.",
          observations: [
            {
              scenario: scenario.id,
              result: "untested" as const,
              live: false,
              actual: "Not run.",
              evidence: [],
              standIns: [],
              unproven: [scenario.expected],
              attempted: ["A hermetic stand-in"],
              missingCapability: scenario.boundary,
              reason: "The subscription cannot be reached from this computer.",
            },
          ],
          evidence: [],
        },
      });
      await report("The gap needs your answer.", undefined, {
        validation: {
          kind: "request",
          request: {
            kind: "gap",
            id: "gap-check",
            head: HEAD,
            scenario: scenario.id,
            missingCapability: scenario.boundary,
            reason: "The subscription cannot be reached from this computer.",
            alternatives: [{ attempted: "A hermetic stand-in", result: "It cannot reach it." }],
            remedies: ["Run it where the subscription is signed in."],
          },
        },
      });
      return { taskId, report };
    };
    const { taskId: taskA, report: reportA } = await recordsGap(1);
    const { taskId: taskB } = await recordsGap(2);
    const { taskId: taskC } = await recordsGap(3);
    const accept = { id: "accept", label: "Accept the gap", default: true };
    const hold = { id: "hold", label: "Keep the change held" };
    // A revision of a reply-held card must answer the captain in-thread;
    // the re-points do, exactly as the first mate answers in the app.
    const emit = (taskId: string, revising = false) =>
      h.supervisor.addFirstmateCard({
        id: "gaps",
        title: "Proceed without the live turn?",
        body: "<p>One check could not run here.</p>",
        actions: [accept, hold],
        taskId,
        ...(revising ? { reply: "Asked again on this card." } : {}),
        validationDecision: { request: "gap-check", action: accept.id },
      });
    const asked = (taskId: string) =>
      h.tasks
        .get(taskId)
        ?.delivery?.liveValidation?.permissions.find(
          (permission) => permission.request.id === "gap-check",
        );
    const cardId = emit(taskA);
    const shownOffer = h.supervisor.cards.shown(cardId)?.offerId;
    if (!shownOffer) throw new Error("the first mate's gap card did not go up");
    // The reply holds the displayed offer while the first mate saves a revision.
    h.supervisor.cards.addMessage(cardId, "captain", "One moment.");
    await reportA("The live turn is no longer part of this check.", undefined, {
      validation: {
        kind: "plan",
        previousRevision: 1,
        reason: "Remove the old check.",
        scenarios: [],
      },
    });
    expect(emit(taskB, true)).toBe(cardId);
    expect(h.supervisor.cards.shown(cardId)).toMatchObject({ taskId: taskA, offerId: shownOffer });
    const saved = h.supervisor.cards.get(cardId);
    if (!saved?.offerId) throw new Error("the replacement has no saved offer");
    expect(saved.taskId).toBe(taskB);
    expect(saved.offerId).not.toBe(shownOffer);
    const binding = { card: cardId, offer: saved.offerId, action: accept.id };
    expect(asked(taskB)).toMatchObject({ state: "requested", decision: binding });

    expect(() => emit(taskC, true)).toThrow("on the task it belongs to now");
    expect(h.supervisor.cards.get(cardId)).toMatchObject({ taskId: taskB, offerId: saved.offerId });
    expect(asked(taskB)).toMatchObject({ state: "requested", decision: binding });
    expect(asked(taskB)?.answer).toBeUndefined();
    expect(asked(taskC)?.decision).toBeUndefined();
  });
});
