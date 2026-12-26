/**
 * One approval card for an asker's waiting calls to one connection
 * (docs/integrations.md, "The rules"; INF-18817's approved plan, for "this
 * solution needs to be generic and can cover other approvals as well").
 * Each case drives a real CrewSupervisor through the crew harness and reads
 * the cards, the record, what ran and what the asker heard. The order rule
 * behind them all is `joinedAsks.rule.test.ts`.
 */
import { OPENED_TEXT_ANSWER } from "@shared/cards";
import { ALLOW_VALUE, allowFieldOf, integrationApprovalsTitle } from "@shared/integrations";
import type { IntegrationAsk } from "@shared/writeAsk";
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  reboot,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { FIRSTMATE_RECIPIENT } from "../storage/inboxStore";
import { seedTask } from "../tasks/seedTask";
import { CardChoiceUnavailableError } from "./cardActions";
import { renderWake } from "./wakes";

fakeCrewTimersEachTest();

const TASK = "t-mail";
const ASKERS = ["firstmate", "crewmate", "panel"] as const;
type Asker = (typeof ASKERS)[number];

/** Nine emails, each an action of its own so a panel, which keeps one ask per action, asks them all. */
function email(n: number, over: Partial<IntegrationAsk> = {}): IntegrationAsk {
  return {
    id: `ia-mail-${n}`,
    kind: "integration",
    integration: "mcp-mail",
    connection: "mcp-mail#1",
    place: "Studio mail",
    action: `send_email_${n}`,
    label: "Send an email",
    effect: "sends",
    reason: `Guest ${n} asked for the recording details.`,
    signature: `send_email_${n}:sends`,
    input: JSON.stringify({
      to: [`guest${n}@example.com`],
      subject: `Recording ${n}`,
      body: "Hi",
    }),
    at: n,
    ...over,
  };
}

function askers(options: { fail?: string; hold?: boolean } = {}) {
  const ran: string[] = [];
  const panelAskAnswered = vi.fn();
  const extras = {
    sendTakenIntegrationAsk: async (
      _row: string,
      taken: { ask: unknown } | { refused: string },
    ) => {
      if (!("ask" in taken))
        return {
          ok: false,
          call: "",
          place: "",
          outcome: { kind: "refused" as const, why: taken.refused },
        };
      const ask = taken.ask as IntegrationAsk;
      ran.push(ask.id);
      if (options.hold) await new Promise(() => {});
      if (ask.id === options.fail) throw new Error("the mail server hung up");
      return {
        ok: true,
        ask,
        call: ask.action,
        place: ask.place,
        outcome: { kind: "ran" as const },
      };
    },
    panelAskAnswered,
  };
  const crewmate = fakeCrewmate();
  const h = setup(crewmate, extras);
  h.supervisor.setFirstmateHooks({
    notifyOp: (wake, origin, ref) => {
      h.inbox.enqueueWake(FIRSTMATE_RECIPIENT, wake, origin, ref);
    },
    retryConverse: vi.fn(),
  });
  seedTask(h.tasks, { id: TASK, title: "Invite the guests", status: "running" });
  const steers = vi.spyOn(h.supervisor.steer, "steerCrewmate");
  const ask = (asker: Asker, given: IntegrationAsk, panel = "guests") => {
    const { integrationAsks } = h.supervisor;
    if (asker === "crewmate") {
      h.tasks.delivery.keepWriteAsk(TASK, given);
      integrationAsks.askIntegration(TASK, given);
    } else if (asker === "firstmate")
      integrationAsks.askIntegrationForFirstmate({ ...given, by: "firstmate" });
    else
      integrationAsks.askIntegrationForPanel({
        ...given,
        by: "panel",
        panel: { key: panel, title: panel },
      });
  };
  const cards = () =>
    h.supervisor.cards.snapshot().filter((card) => card.id.startsWith("integration-ask-"));
  const rows = (id: string) =>
    [...(h.supervisor.cards.get(id)?.body ?? "").matchAll(/data-inf-ask-row="([^"]+)"/g)].map(
      (match) => match[1],
    );
  const press = (id: string, unticked: string[] = [], offerId?: string) =>
    h.supervisor.cardActions.act(
      id,
      "once",
      "chrome",
      {
        answers: rows(id).map((key) => {
          const ask = key?.split("#")[0] ?? "";
          return {
            name: allowFieldOf(ask),
            values: unticked.includes(ask) ? [] : [ALLOW_VALUE],
            changed: unticked.includes(ask),
          };
        }),
      },
      { id: "gesture-0001", offerId: offerId ?? h.supervisor.cards.get(id)?.offerId },
    );
  const wakes = () =>
    h.inbox
      .allFor(FIRSTMATE_RECIPIENT)
      .map((row) => renderWake(row))
      .filter((text) => text.includes("ia-mail-"));
  return { ...h, extras, ran, panelAskAnswered, steers, ask, cards, rows, press, wakes };
}

const NINE = Array.from({ length: 9 }, (_, n) => n + 1);
const IDS = NINE.map((n) => `ia-mail-${n}`);

describe("an asker's waiting calls share one card (INF-18817)", () => {
  it.each(ASKERS)(
    "lists a %s's nine calls as nine ticked rows, and one press runs them once each, oldest first",
    async (asker) => {
      const h = askers();
      for (const n of NINE) h.ask(asker, email(n));
      const [card, ...others] = h.cards();
      expect(others).toEqual([]);
      expect(card?.title).toBe(integrationApprovalsTitle(9, "Studio mail"));
      expect(h.rows(card?.id ?? "")).toEqual(IDS);
      expect(card?.body.match(/type="checkbox"[^>]* checked>/g)).toHaveLength(9);
      for (const n of NINE) expect(card?.body).toContain(`guest${n}@example.com`);
      if (asker !== "crewmate") {
        const filed = h.tasks.listLive().filter((row) => row.id !== TASK);
        expect(filed.map((row) => row.title)).toEqual([card?.title]);
      }

      h.press(card?.id ?? "");
      await tick();
      expect(h.ran).toEqual(IDS);
      expect(h.cards()).toEqual([]);
      if (asker === "firstmate") {
        expect(h.wakes()).toHaveLength(1);
        for (const id of IDS) expect(h.wakes()[0]).toContain(id);
      } else if (asker === "panel")
        expect(h.panelAskAnswered.mock.calls).toEqual(IDS.map((id) => [id, false]));
      else {
        expect(h.steers).toHaveBeenCalledTimes(1);
        const told = JSON.stringify(h.steers.mock.calls[0]?.[1]);
        for (const id of IDS) expect(told).toContain(id);
      }
    },
  );

  it.each(ASKERS)(
    "never runs a %s's unticked row, and runs the rest past one that fails",
    async (asker) => {
      const h = askers({ fail: "ia-mail-4" });
      for (const n of NINE) h.ask(asker, email(n));
      const id = h.cards()[0]?.id ?? "";
      h.press(id, ["ia-mail-2"]);
      await tick();
      expect(h.ran).toEqual(IDS.filter((one) => one !== "ia-mail-2"));
      if (asker === "firstmate") {
        expect(h.wakes()).toHaveLength(1);
        expect(h.wakes()[0]).toContain("the mail server hung up");
        expect(h.wakes()[0]).toContain("ia-mail-2");
      }
      if (asker === "panel")
        expect(new Map(h.panelAskAnswered.mock.calls as [string, boolean][])).toEqual(
          new Map(IDS.map((one) => [one, one === "ia-mail-2"])),
        );
    },
  );

  it.each(ASKERS)(
    "tags a row that joins a %s's card last, and refuses a press on the drawing before it",
    async (asker) => {
      const h = askers();
      h.ask(asker, email(1));
      h.ask(asker, email(2));
      const before = h.cards()[0];
      h.ask(asker, email(3));
      const after = h.cards()[0];
      expect(after?.id).toBe(before?.id);
      expect(h.rows(after?.id ?? "")).toEqual(["ia-mail-1", "ia-mail-2", "ia-mail-3"]);
      const [, , last = ""] = (after?.body ?? "").split('<li class="inf-ask"').slice(1);
      expect(last).toContain("inf-ask-joined");
      expect((after?.body ?? "").split("inf-ask-joined")).toHaveLength(2);

      expect(() => h.press(after?.id ?? "", [], before?.offerId)).toThrow(
        CardChoiceUnavailableError,
      );
      await tick();
      expect(h.ran).toEqual([]);
      expect(h.cards()).toHaveLength(1);
    },
  );

  it("keeps two connections, two panels and a place's own question on cards of their own", () => {
    const h = askers();
    h.ask("firstmate", email(1));
    h.ask("firstmate", email(2, { connection: "mcp-mail#2", place: "Home mail" }));
    h.ask("panel", email(3), "guests");
    h.ask("panel", email(4), "billing");
    h.ask("crewmate", email(5));
    h.ask(
      "firstmate",
      email(6, {
        confirm: {
          message: "Send it?",
          question: "Send it?",
          options: [{ value: "YES", label: "Send" }],
          state: "{}",
        },
      }),
    );
    expect(h.cards()).toHaveLength(6);
  });

  it("puts the first mate's changed call in the old one's row, unticked still, and never runs the old version", async () => {
    const h = askers();
    for (const n of [1, 2]) h.ask("firstmate", email(n));
    const before = h.cards()[0];
    const id = h.supervisor.integrationAsks.askIntegrationForFirstmate(
      email(1, { id: "ia-new", by: "firstmate", input: JSON.stringify({ subject: "Corrected" }) }),
      "ia-mail-1",
    );
    expect(id).toBe(before?.id);
    expect(h.rows(id)).toEqual(["ia-mail-1#1", "ia-mail-2"]);
    const body = h.supervisor.cards.get(id)?.body ?? "";
    expect(body).toContain("Corrected");
    expect(body).not.toContain("guest1@example.com");
    // The row keeps its box's name, so the captain's saved untick still answers it.
    expect(body).toContain(`name="${allowFieldOf("ia-mail-1")}"`);
    expect(() => h.press(id, [], before?.offerId)).toThrow(CardChoiceUnavailableError);
    h.press(id, ["ia-mail-1"]);
    await tick();
    expect(h.ran).toEqual(["ia-mail-2"]);
  });

  // docs/integrations.md, "The rules": a card that would read the same keeps its offer.
  it("keeps the offer of a card with a changed row over a start, so the captain's open reading still answers", async () => {
    const h = askers();
    for (const n of [1, 2]) h.ask("firstmate", email(n));
    h.supervisor.integrationAsks.askIntegrationForFirstmate(
      email(1, { id: "ia-new", by: "firstmate", input: JSON.stringify({ subject: "Corrected" }) }),
      "ia-mail-1",
    );
    const offer = h.cards()[0]?.offerId;
    const again = reboot(
      { paths: h.paths, db: h.db, workspace: h.workspace },
      async () => fakeCrewmate(),
      h.extras,
    );
    again.setFirstmateHooks({ notifyOp: vi.fn(), retryConverse: vi.fn() });
    await tick();
    const card = again.cards.snapshot().find((one) => one.id.startsWith("integration-ask-"));
    expect(card?.body).toContain("Corrected");
    expect(offer).toBeDefined();
    expect(card?.offerId).toBe(offer);
    await again.disposeAll();
  });

  it("tells the first mate a reply's untick and never which text the captain opened to read", () => {
    const h = askers();
    for (const n of [1, 2]) h.ask("firstmate", email(n));
    const id = h.cards()[0]?.id ?? "";
    const thread = h.supervisor.cardActions.replyToCard(
      id,
      "Leave this one until Monday.",
      undefined,
      undefined,
      [
        { name: allowFieldOf("ia-mail-1"), values: [], changed: true },
        { name: `${OPENED_TEXT_ANSWER}ia-mail-2/1`, values: [], changed: true },
      ],
    );
    const told = JSON.stringify(thread);
    expect(told).toContain(allowFieldOf("ia-mail-1"));
    expect(told).not.toContain(OPENED_TEXT_ANSWER);
  });

  it("refuses a change that names another action's call, another asker's or one already answered, and keeps the card as it was", async () => {
    const h = askers();
    h.ask("firstmate", email(1));
    h.ask("panel", email(2));
    const change = (n: number, replaces: string) => () =>
      h.supervisor.integrationAsks.askIntegrationForFirstmate(
        email(n, { id: "ia-new", by: "firstmate" }),
        replaces,
      );
    const mine = h.cards().find((card) => card.body.includes("guest1@example.com"));
    expect(change(3, "ia-mail-1")).toThrow(/ia-mail-1/);
    expect(change(2, "ia-mail-2")).toThrow(/ia-mail-2/);
    expect(h.supervisor.cards.get(mine?.id ?? "")?.body).toBe(mine?.body);
    h.press(mine?.id ?? "");
    await tick();
    expect(change(1, "ia-mail-1")).toThrow(/ia-mail-1/);
    expect(h.ran).toEqual(["ia-mail-1"]);
  });

  it.each(ASKERS)(
    "runs none of a %s's calls again after a stop part way through a press",
    async (asker) => {
      const h = askers({ hold: true });
      for (const n of [1, 2, 3]) h.ask(asker, email(n));
      h.press(h.cards()[0]?.id ?? "");
      await tick();
      expect(h.ran).toEqual(["ia-mail-1"]);
      const again = reboot(
        { paths: h.paths, db: h.db, workspace: h.workspace },
        async () => fakeCrewmate(),
        h.extras,
      );
      again.setFirstmateHooks({ notifyOp: vi.fn(), retryConverse: vi.fn() });
      await tick();
      expect(h.ran).toEqual(["ia-mail-1"]);
      expect(
        again.cards.snapshot().filter((card) => card.id.startsWith("integration-ask-")),
      ).toEqual([]);
      await again.disposeAll();
    },
  );
});
