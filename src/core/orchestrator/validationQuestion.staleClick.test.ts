/**
 * "One decision is one card offer" (docs/delivery-rigor.md) at the click
 * door: a card the task's validation still asks on - on the offer it shows
 * or the one waiting saved behind it - answers nothing from a click that
 * misses the live question, whoever sent the click. A body's script is no
 * exception: passing it through as an ordinary choice would resolve the card
 * by id and close the ask the captain never answered. A click that answers
 * the question on show is an ordinary answer: it records the decision and
 * ends the card, as every answer does. Each case drives the captain's click
 * on a real crewmate card through `CardActions`.
 */
import { describe, expect, it, vi } from "vitest";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { noSurfaceProof } from "../../../tests/helpers/liveValidation";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { TaskDelivery } from "../storage/taskRecords";
import { seedProject } from "../workspace/seedProject";

fakeCrewTimersEachTest();

const HEAD = "a".repeat(40);
const NEXT = "b".repeat(40);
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

/** A builder's decision card on the stage, and the task asked about one check on that exact offer. */
async function askedCard(ask: "requested" | "expired") {
  const crewmate = fakeCrewmate();
  const h = setup(crewmate);
  seedProject(h.db, {
    id: "proof",
    name: "proof",
    path: scratchDir("infinitary-stale-click-"),
    origin: "https://github.com/octo/proof.git",
    delivery: "direct-pr",
  });
  const { taskId } = await h.supervisor.intake.commission({
    title: "Prove the turn",
    intent: intentOf("prove the turn on the real model"),
    repoId: "proof",
  });
  await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
  const title = "Proceed without the live turn?";
  h.specs[0]?.onCard?.({
    title,
    body: "<p>The live turn cannot run here. Accept, or keep the change held.</p>",
    actions: [
      { id: "accept", label: "Accept", default: true },
      { id: "hold", label: "Keep the change held" },
    ],
  });
  await endTurn(crewmate, taskId, "The live turn's answer waits on you.");
  const card = h.supervisor.cards.snapshot().find((entry) => entry.title === title);
  if (!card) throw new Error("the card did not go up");
  // The task's record keeps the ask bound to this exact offer: requested
  // while it waits, or expired the way a retirement leaves its binding on
  // the offer it retired, where it still holds the card's place.
  seedDelivery(h.tasks, taskId, {
    liveValidation: {
      ...noSurfaceProof(HEAD),
      scenarios: [scenario],
      permissions: [
        {
          request: { kind: "check", id: "export-check", head: HEAD, scenario: scenario.id },
          scenario,
          state: ask,
          at: 1,
          decision: { card: card.id, offer: card.offerId, action: "accept" },
        },
      ],
    } as unknown as TaskDelivery["liveValidation"],
  });
  await tick();
  return { h, taskId, card };
}

/**
 * The same card and ask, with the crewmate's session still mid-turn: the
 * card goes up through its own show (`showOpenCard`, the per-card close-out
 * of a write the author lets down), so a later write from that turn waits
 * behind the shown offer, as a mid-turn revision does in a live app.
 */
async function askedLive() {
  const crewmate = fakeCrewmate();
  const h = setup(crewmate);
  seedProject(h.db, {
    id: "proof",
    name: "proof",
    path: scratchDir("infinitary-stale-click-"),
    origin: "https://github.com/octo/proof.git",
    delivery: "direct-pr",
  });
  const { taskId } = await h.supervisor.intake.commission({
    title: "Prove the turn",
    intent: intentOf("prove the turn on the real model"),
    repoId: "proof",
  });
  await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
  // The task's version is readable, so a binding the author asks on goes
  // to the guard instead of dying on the head read first.
  vi.mocked(h.workspace.branchHead).mockResolvedValue(HEAD);
  await h.specs[0]?.onCard?.({
    id: "turn",
    title: "Proceed without the live turn?",
    body: "<p>The live turn cannot run here. Accept, or keep the change held.</p>",
    actions: [
      { id: "accept", label: "Accept", default: true },
      { id: "hold", label: "Keep the change held" },
    ],
  });
  const raised = h.supervisor.cards
    .snapshot()
    .find((entry) => entry.title === "Proceed without the live turn?");
  if (!raised) throw new Error("the card did not go up");
  h.supervisor.cards.showOpenCard(raised.id);
  const card = h.supervisor.cards.shown(raised.id);
  if (!card) throw new Error("the card did not reach the stage");
  await tick();
  return { h, taskId, card };
}

describe("a click that misses the live validation question", () => {
  it("is refused from a body's script as from the footer, while the ask expired on the shown offer", async () => {
    const { h, card } = await askedCard("expired");
    const shown = h.supervisor.cards.shown(card.id);
    const gesture = { id: "gesture-1", offerId: shown?.offerId, lifecycleId: shown?.lifecycleId };
    // A frame gesture naming this offer used to fall through to ordinary
    // resolution - closing the card and the ask's place with it.
    expect(() =>
      h.supervisor.cardActions.act(card.id, "accept", "frame", "accept", gesture),
    ).toThrow();
    expect(h.supervisor.cards.get(card.id)?.status).toBe("ready");
    // The footer is refused the same way for the same miss.
    expect(() =>
      h.supervisor.cardActions.act(card.id, "accept", "chrome", undefined, {
        ...gesture,
        id: "gesture-2",
      }),
    ).toThrow();
    expect(h.supervisor.cards.get(card.id)?.status).toBe("ready");
    expect(h.supervisor.cards.shown(card.id)?.offerId).toBe(shown?.offerId);
  });

  it("answers only the live offer: another offer's click is refused, the shown one approves", async () => {
    const { h, taskId, card } = await askedCard("requested");
    const shown = h.supervisor.cards.shown(card.id);
    // A click naming another offer than the asked one answers nothing and
    // leaves the card standing.
    expect(() =>
      h.supervisor.cardActions.act(card.id, "accept", "chrome", undefined, {
        id: "gesture-1",
        offerId: "offer-gone",
        lifecycleId: shown?.lifecycleId,
      }),
    ).toThrow();
    expect(h.supervisor.cards.get(card.id)?.status).toBe("ready");
    // The shown offer's own click is an ordinary answer: it records the
    // approval and ends the card.
    h.supervisor.cardActions.act(card.id, "accept", "chrome", undefined, {
      id: "gesture-2",
      offerId: shown?.offerId,
      lifecycleId: shown?.lifecycleId,
    });
    await tick();
    expect(
      h.tasks
        .get(taskId)
        ?.delivery?.liveValidation?.permissions.find((item) => item.request.id === "export-check")
        ?.state,
    ).toBe("approved");
  });

  it("answers nothing while the re-ask waits behind the shown offer: the click is refused and the replacement reaches the stage", async () => {
    // The card went up and holds its ask; the crewmate session stays live,
    // as it is while a turn runs, so its revision waits saved behind the
    // question on show.
    const { h, taskId, card } = await askedLive();
    const shown = h.supervisor.cards.shown(card.id);
    if (!shown?.offerId) throw new Error("the asked card shows no offer");
    await h.specs[0]?.onCard?.({
      id: "turn",
      title: "Proceed without the next live turn?",
      body: "<p>The next turn cannot run here either. Accept, or keep held.</p>",
      actions: [
        { id: "accept", label: "Accept", default: true },
        { id: "hold", label: "Keep the change held" },
      ],
    });
    const saved = h.supervisor.cards.get(card.id);
    if (!saved?.offerId || saved.offerId === shown.offerId)
      throw new Error("the revision did not wait behind the shown question");
    // The re-ask moved the request's binding to the saved offer: the offer
    // on show asks nothing now.
    seedDelivery(h.tasks, taskId, {
      liveValidation: {
        ...noSurfaceProof(HEAD),
        scenarios: [scenario],
        permissions: [
          {
            request: { kind: "check", id: "export-check", head: HEAD, scenario: scenario.id },
            scenario,
            state: "requested",
            at: 1,
            decision: { card: card.id, offer: saved.offerId, action: "accept" },
          },
        ],
      } as unknown as TaskDelivery["liveValidation"],
    });
    await tick();
    // The click names the offer on show, which asks nothing: it records
    // nothing and closes nothing, and the saved question reaches the stage.
    expect(() =>
      h.supervisor.cardActions.act(card.id, "accept", "chrome", undefined, {
        id: "gesture-1",
        offerId: shown.offerId,
        lifecycleId: shown.lifecycleId,
      }),
    ).toThrow();
    await tick();
    expect(
      h.tasks
        .get(taskId)
        ?.delivery?.liveValidation?.permissions.find((item) => item.request.id === "export-check")
        ?.state,
    ).toBe("requested");
    expect(h.supervisor.cards.get(card.id)?.status).toBe("ready");
    expect(h.supervisor.cards.shown(card.id)?.offerId).toBe(saved.offerId);
    // The refusal cleared and rewrote nothing: the request still waits,
    // unanswered, bound to the saved offer.
    const asked = () =>
      h.tasks
        .get(taskId)
        ?.delivery?.liveValidation?.permissions.find((item) => item.request.id === "export-check");
    expect(asked()?.state).toBe("requested");
    expect(asked()?.decision?.offer).toBe(saved.offerId);
    // The replacement stands as a live question, and the old offer answers
    // nothing against it: naming the offer that left the stage is refused
    // again, the binding and the card untouched.
    expect(() =>
      h.supervisor.cardActions.act(card.id, "accept", "chrome", undefined, {
        id: "gesture-2",
        offerId: shown.offerId,
        lifecycleId: h.supervisor.cards.shown(card.id)?.lifecycleId,
      }),
    ).toThrow();
    expect(asked()?.state).toBe("requested");
    expect(h.supervisor.cards.get(card.id)?.status).toBe("ready");
    // The preserved binding answers from the replacement itself, and the
    // card ends.
    h.supervisor.cardActions.act(card.id, "accept", "chrome", undefined, {
      id: "gesture-3",
      offerId: saved.offerId,
      lifecycleId: h.supervisor.cards.shown(card.id)?.lifecycleId,
    });
    await tick();
    expect(asked()?.state).toBe("approved");
    expect(h.supervisor.cards.get(card.id)).toBeUndefined();
  });

  it("refuses a Decline made from the obsolete shown ask while the replacement waits, which then answers from its own offer", async () => {
    // The effect asked on the shown offer can no longer land - its version
    // moved - and the revision saved behind asks the current question. The
    // obsolete ask still counts as the shown offer's ask, so the click door,
    // not only the binder's acceptance checks, must protect the replacement
    // from every closing choice made on an offer that answers nothing.
    const { h, taskId, card } = await askedLive();
    const shown = h.supervisor.cards.shown(card.id);
    if (!shown?.offerId) throw new Error("the asked card shows no offer");
    await h.specs[0]?.onCard?.({
      id: "turn",
      title: "Proceed without the next live turn?",
      body: "<p>The next turn cannot run here either. Accept, or keep held.</p>",
      actions: [
        { id: "accept", label: "Accept", default: true },
        { id: "hold", label: "Keep the change held" },
      ],
    });
    const saved = h.supervisor.cards.get(card.id);
    if (!saved?.offerId || saved.offerId === shown.offerId)
      throw new Error("the revision did not wait behind the shown question");
    seedDelivery(h.tasks, taskId, {
      liveValidation: {
        ...noSurfaceProof(HEAD),
        scenarios: [scenario],
        permissions: [
          {
            request: {
              kind: "effect",
              id: "post-release-comment",
              head: NEXT,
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
            at: 2,
            decision: { card: card.id, offer: shown.offerId, action: "accept" },
          },
          {
            request: { kind: "check", id: "export-check", head: HEAD, scenario: scenario.id },
            scenario,
            state: "requested",
            at: 3,
            decision: { card: card.id, offer: saved.offerId, action: "accept" },
          },
        ],
      } as unknown as TaskDelivery["liveValidation"],
    });
    await tick();
    const asked = (id: string) =>
      h.tasks
        .get(taskId)
        ?.delivery?.liveValidation?.permissions.find((item) => item.request.id === id);
    // The ordinary alternate footer action resolves the card by id: while a
    // distinct question waits on the saved offer it records nothing, declines
    // even the obsolete ask nothing, and brings the replacement to the stage.
    expect(() =>
      h.supervisor.cardActions.act(card.id, "hold", "chrome", undefined, {
        id: "gesture-1",
        offerId: shown.offerId,
        lifecycleId: shown.lifecycleId,
      }),
    ).toThrow();
    await tick();
    expect(asked("post-release-comment")?.state).toBe("requested");
    expect(asked("export-check")?.state).toBe("requested");
    expect(asked("export-check")?.decision?.offer).toBe(saved.offerId);
    expect(h.supervisor.cards.get(card.id)?.status).toBe("ready");
    expect(h.supervisor.cards.shown(card.id)?.offerId).toBe(saved.offerId);
    // The preserved replacement answers from its own offer, and the card
    // ends like any other answer.
    h.supervisor.cardActions.act(card.id, "accept", "chrome", undefined, {
      id: "gesture-2",
      offerId: saved.offerId,
      lifecycleId: h.supervisor.cards.shown(card.id)?.lifecycleId,
    });
    await tick();
    expect(asked("export-check")?.state).toBe("approved");
    expect(h.supervisor.cards.get(card.id)).toBeUndefined();
  });

  it("refuses Got it on a retired note while the saved revision carries the next question", async () => {
    // The same protection at the note sibling of the closing choice: the
    // retirement note stays on the stage while a re-ask is saved behind it,
    // and Got it, which resolves by id, would drop that question unheard.
    const { h, taskId, card } = await askedLive();
    const shown = h.supervisor.cards.shown(card.id);
    if (!shown?.offerId) throw new Error("the asked card shows no offer");
    seedDelivery(h.tasks, taskId, {
      liveValidation: {
        ...noSurfaceProof(HEAD),
        scenarios: [scenario],
        permissions: [
          {
            request: { kind: "check", id: "export-check", head: HEAD, scenario: scenario.id },
            scenario,
            state: "requested",
            at: 1,
            decision: { card: card.id, offer: shown.offerId, action: "accept" },
          },
        ],
      } as unknown as TaskDelivery["liveValidation"],
    });
    await tick();
    // The scenario moves, and the click on the asked offer retires it to the
    // note the refusal writes - no replacement waited when it was written.
    const moved = { ...scenario, action: "Run two turns on Claude and read its replies." };
    seedDelivery(h.tasks, taskId, {
      liveValidation: {
        ...noSurfaceProof(HEAD),
        scenarios: [moved],
        permissions: [
          {
            request: { kind: "check", id: "export-check", head: HEAD, scenario: scenario.id },
            scenario,
            state: "requested",
            at: 1,
            decision: { card: card.id, offer: shown.offerId, action: "accept" },
          },
        ],
      } as unknown as TaskDelivery["liveValidation"],
    });
    expect(() =>
      h.supervisor.cardActions.act(card.id, "accept", "chrome", undefined, {
        id: "gesture-1",
        offerId: shown.offerId,
        lifecycleId: shown.lifecycleId,
      }),
    ).toThrow();
    await tick();
    const note = h.supervisor.cards.shown(card.id);
    if (note?.actions.length) throw new Error("the refused offer did not retire to a note");
    // The author re-asks the changed question behind the note, and the
    // binding lands on the saved revision's own offer.
    await h.specs[0]?.onCard?.({
      id: "turn",
      title: "Proceed without the live turn?",
      body: "<p>The live turn cannot run here. Accept, or keep the change held.</p>",
      actions: [
        { id: "accept", label: "Accept", default: true },
        { id: "hold", label: "Keep the change held" },
      ],
    });
    const behind = h.supervisor.cards.get(card.id);
    if (!behind?.offerId || behind.offerId === (note?.offerId ?? ""))
      throw new Error("the re-ask did not wait behind the note");
    seedDelivery(h.tasks, taskId, {
      liveValidation: {
        ...noSurfaceProof(HEAD),
        scenarios: [moved],
        permissions: [
          {
            request: { kind: "check", id: "export-check", head: HEAD, scenario: moved.id },
            scenario: moved,
            state: "requested",
            at: 2,
            decision: { card: card.id, offer: behind.offerId, action: "accept" },
          },
        ],
      } as unknown as TaskDelivery["liveValidation"],
    });
    await tick();
    // Got it on the note records nothing while that question waits: it
    // brings the live question to the stage instead.
    expect(h.supervisor.cards.pressNote(note as never)).toBeUndefined();
    expect(h.supervisor.cards.shown(card.id)?.offerId).toBe(behind.offerId);
    const asked = () =>
      h.tasks
        .get(taskId)
        ?.delivery?.liveValidation?.permissions.find((item) => item.request.id === "export-check");
    expect(asked()?.state).toBe("requested");
    expect(asked()?.decision?.offer).toBe(behind.offerId);
  });

  it("refuses a revision that brings a different question while the asked one still stands, and takes the same question re-asked", async () => {
    // The card went up and holds its ask; the session stays live, and the
    // task's record carries one more recorded check no card has asked.
    const { h, taskId, card } = await askedLive();
    const shown = h.supervisor.cards.shown(card.id);
    if (!shown?.offerId) throw new Error("the asked card shows no offer");
    seedDelivery(h.tasks, taskId, {
      liveValidation: {
        ...noSurfaceProof(HEAD),
        scenarios: [scenario],
        permissions: [
          {
            request: { kind: "check", id: "export-check", head: HEAD, scenario: scenario.id },
            scenario,
            state: "requested",
            at: 1,
            decision: { card: card.id, offer: shown.offerId, action: "accept" },
          },
          {
            request: { kind: "check", id: "fresh-check", head: HEAD, scenario: scenario.id },
            scenario,
            state: "requested",
            at: 2,
          },
        ],
      } as unknown as TaskDelivery["liveValidation"],
    });
    await tick();
    // Asking the new question on this card is refused before either offer
    // is written: the question on show can still be answered, and its
    // answer would close this card with the new question unseen.
    await expect(
      h.specs[0]?.onCard?.({
        id: "turn",
        title: "Proceed without the fresh check?",
        body: "<p>Accept, or keep the change held.</p>",
        actions: [
          { id: "accept", label: "Accept", default: true },
          { id: "hold", label: "Keep the change held" },
        ],
        validationDecision: { request: "fresh-check", action: "accept" },
      }),
    ).rejects.toThrow("a different question goes on a card of its own");
    expect(h.supervisor.cards.get(card.id)?.offerId).toBe(shown.offerId);
    // Re-asking the question this card holds - the replaced offer's own -
    // stands: the revision goes up as a saved replacement.
    await h.specs[0]?.onCard?.({
      id: "turn",
      title: "Proceed without the live turn?",
      body: "<p>Asked again about the current facts. Accept, or keep held.</p>",
      actions: [
        { id: "accept", label: "Accept", default: true },
        { id: "hold", label: "Keep the change held" },
      ],
      validationDecision: { request: "export-check", action: "accept" },
    });
    expect(h.supervisor.cards.get(card.id)?.offerId).not.toBe(shown.offerId);
    // The replaced case too: once the version moves, the effect this card
    // still shows answers nothing, so a revision may bring the current
    // version's different question onto the same card.
    const saved = h.supervisor.cards.get(card.id);
    // The version moved and the review there clears the new effect, as the
    // Careful flow records it before the crewmate may ask.
    const moved = noSurfaceProof(NEXT);
    moved.reviews = moved.reviews.map((entry) => ({
      ...entry,
      effects: ["ship-note-effect"],
    }));
    seedDelivery(h.tasks, taskId, {
      liveValidation: {
        ...moved,
        scenarios: [scenario],
        permissions: [
          {
            request: {
              kind: "effect",
              id: "post-release-comment",
              head: HEAD,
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
            at: 3,
            decision: { card: card.id, offer: shown.offerId, action: "accept" },
          },
          {
            request: {
              kind: "effect",
              id: "ship-note-effect",
              head: NEXT,
              scenario: scenario.id,
              action: "Ship the change and post its note.",
              destination: "The project's default branch.",
              audience: "Everyone using the next release.",
              visibility: "others",
              persistent: true,
              purpose: "Deliver what the captain approved.",
              lastingEffects: "The change ships and its note is posted.",
              cleanup: "None: a ship is not taken back.",
              access: "The project's forge with the person's sign-in.",
              preChange: false,
              prerequisitePublication: false,
            },
            scenario,
            state: "requested",
            at: 4,
          },
        ],
      } as unknown as TaskDelivery["liveValidation"],
    });
    vi.mocked(h.workspace.branchHead).mockResolvedValue(NEXT);
    await h.specs[0]?.onCard?.({
      id: "turn",
      title: "Ship the note at the new version?",
      body: "<p>The asked version is gone; this one ships. Accept, or keep held.</p>",
      actions: [
        { id: "accept", label: "Accept", default: true },
        { id: "hold", label: "Keep the change held" },
      ],
      validationDecision: { request: "ship-note-effect", action: "accept" },
    });
    expect(h.supervisor.cards.get(card.id)?.offerId).not.toBe(saved?.offerId);
    const effects = () =>
      h.tasks
        .get(taskId)
        ?.delivery?.liveValidation?.permissions.filter((item) => item.request.kind === "effect");
    expect(effects()?.find((item) => item.request.id === "post-release-comment")?.state).toBe(
      "requested",
    );
  });
});
