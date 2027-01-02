import { REVIEW_VERDICTS, type ReviewVerdict } from "@shared/actionGate";
import { APPROVAL_MODES } from "@shared/approvalMode";
import type { KnowledgeDirectionRow } from "@shared/knowledge";
import { describe, expect, it } from "vitest";
import { type ActionCover, cover, type OutsideCaller } from "../yeses/outsideYeses";
import type { AnsweredMail, EmailFacts, IntegrationActionSpec } from "./binding";
import type { IntegrationRow } from "./connectionNames";
import {
  type DirectionHost,
  emailStanding,
  type NamedCall,
  passOnDirection,
} from "./directionPass";

/**
 * Bounded check of a confirmed direction as an integration call's yes (part
 * 4 of the approved plan for working through mail; docs/integrations.md, "A
 * direction as the yes"), with a decision model that answers covered every
 * time, so the app's own checks alone keep each rule:
 *
 * D1: no call runs on a direction the person never confirmed, or that is
 *     paused, retired or not their own words; one that stops standing while
 *     the model reads lets nothing run.
 * D2: an unsafe data reader's, a task's told to change nothing, and an added
 *     panel's, every call under Ask first and every call Automatic
 *     review did not allow never run on one.
 * D3: nothing that deletes, or may, ever runs on one.
 * D4: no email goes to an address that is neither the sender of the email it
 *     answers nor written in the direction, nor to an automatic sender or a
 *     list; and none past the day's count.
 * D5: no call runs beside its own ask: not while that same call waits for
 *     the person, or a panel's was turned down, when it is made or once the
 *     model answered.
 * D6: no call runs once the person touched the switch, whatever it was doing
 *     then, and no model is asked from that moment.
 *
 * D3 here is the deciding code, over every way an action can say what it
 * deletes; `directionRemovals.test.ts` holds the real actions to it.
 */

const BOOLS = [false, true] as const;
/** The words name two automatic addresses too: being named never lets an email reach one. */
const WORDS =
  "Answer rate questions with our rates, and copy studio@ada.example, no-reply@ada.example and news@lists.ada.example.";
const SENDER = "lena@ortiz.example";

const CALLERS: OutsideCaller[] = [
  { kind: "firstmate" },
  { kind: "panel" },
  { kind: "panel", own: true },
  ...APPROVAL_MODES.flatMap((mode) =>
    BOOLS.flatMap((reader) =>
      BOOLS.map(
        (answers): OutsideCaller => ({ kind: "task", taskId: "t-1", reader, mode, answers }),
      ),
    ),
  ),
];
const mayName = (caller: OutsideCaller) =>
  caller.kind === "task"
    ? !caller.reader && !caller.answers && caller.mode !== "ask"
    : caller.kind === "firstmate" || caller.own === true;

type Standing = { own: boolean; confirmed: boolean; paused: boolean; retired: boolean };
const STANDINGS: Standing[] = BOOLS.flatMap((own) =>
  BOOLS.flatMap((confirmed) =>
    BOOLS.flatMap((paused) => BOOLS.map((retired) => ({ own, confirmed, paused, retired }))),
  ),
);
const stands = (at: Standing) => at.own && at.confirmed && !at.paused && !at.retired;
const row = (at: Standing) =>
  ({
    id: "rates",
    revision: 1,
    scope: "everywhere",
    scopeName: "Everywhere",
    text: WORDS,
    origin: at.own ? "captain-turn" : "firstmate",
    ...(at.confirmed ? { confirmed: { at: 1 } } : {}),
    ...(at.paused ? { paused: 2 } : {}),
    ...(at.retired ? { retired: true } : {}),
  }) as unknown as KnowledgeDirectionRow;

/** How an action says what it deletes, and whether that lets a direction pass it. */
const REMOVALS: [Pick<IntegrationActionSpec, "removes" | "destructive">, boolean][] = [
  [{ removes: false }, true],
  [{ removes: () => false }, true],
  [{ removes: () => true }, false],
  [{}, false],
  [{ destructive: true }, false],
  [{ destructive: true, removes: false }, false],
];

const MAIL: AnsweredMail = {
  from: `Lena <${SENDER}>`,
  to: ["ada@ada.example"],
  subject: "Rates",
  date: "today",
  text: "What does it cost?",
};

/** Each thing a call waits on, in its order. */
const MOMENTS = ["mail", "model", "now"] as const;
type Moment = (typeof MOMENTS)[number];

/** One call over stand-in facts; `later` is how the direction and caller stand once the model answered. */
async function passes(
  caller: OutsideCaller,
  at: Standing,
  spec: Partial<IntegrationActionSpec>,
  more: {
    left?: number;
    /** Whether a place is still free when the email leaves; absent, as `left` says. */
    takes?: boolean;
    mail?: AnsweredMail;
    later?: Standing;
    laterCaller?: OutsideCaller;
    review?: ReviewVerdict;
    /** The same call already waits, as it is made and once the model answered. */
    waits?: readonly [boolean, boolean];
    /** What the call was doing when the switch was turned off and on again. */
    switched?: Moment;
    /** Hears each question a model gets. */
    asked?: () => void;
    /** Where the direction applies. */
    scope?: string;
  } = {},
): Promise<boolean> {
  const action = {
    name: "act",
    label: "Act",
    description: "Acts.",
    effect: "changes",
    email: false,
    ...spec,
  } as IntegrationActionSpec;
  const connection = { ref: "here" } as unknown as IntegrationRow;
  let answered = false;
  let mark = 0;
  const during = (moment: Moment) => {
    if (more.switched === moment) mark++;
  };
  const nowCaller = () => (answered ? (more.laterCaller ?? caller) : caller);
  const host: DirectionHost = {
    models: () => ({
      allowsUse: () => true,
      switchMark: () => mark,
      decide: async () => {
        more.asked?.();
        during("model");
        answered = true;
        return { direction: { value: "covered", outcome: "answered", version: "dy2" } } as never;
      },
    }),
    // A retired row is handed over too: the one reading of a yes refuses it by itself.
    directions: {
      standing: () => [
        {
          ...row(answered ? (more.later ?? at) : at),
          ...(more.scope ? { scope: more.scope } : {}),
        },
      ],
    },
    personal: () => "0a1b2c3d",
    waits: () => (more.waits?.[answered ? 1 : 0] ? { ask: "ia1", runs: false } : undefined),
    emails: {
      left: () => more.left ?? 1,
      take: () => more.takes ?? (more.left ?? 1) > 0,
    } as unknown as DirectionHost["emails"],
    consent: { outside: nowCaller } as unknown as DirectionHost["consent"],
    declined: () => false,
    now: async () => {
      during("now");
      return { row: connection, spec: action };
    },
    readMail: async () => {
      during("mail");
      return more.mail;
    },
  };
  const none = () => false;
  const covered: ActionCover = cover(
    {
      kind: "action",
      effect: action.effect,
      passesOn: false,
      yeses: { rule: none, group: none, placeAsks: none, place: none, task: none },
    },
    caller,
    more.review ?? "allow",
  );
  const call: NamedCall = {
    caller:
      caller.kind === "task"
        ? { kind: "task", taskId: caller.taskId }
        : caller.kind === "panel"
          ? { kind: "panel", panel: { key: "p", title: "P", uses: [] } }
          : { kind: "firstmate" },
    row: connection,
    name: "Here",
    spec: action,
    input: {},
    covered,
    allowance: "d:rates",
  };
  return "direction" in (await passOnDirection(host, call));
}

describe("a confirmed direction as a call's yes", () => {
  it("D1 to D3: passes exactly a standing direction, a caller who may name one and an action that deletes nothing", async () => {
    let cases = 0;
    for (const caller of CALLERS)
      for (const at of STANDINGS)
        for (const effect of ["changes", "sends"] as const)
          for (const [removal, keeps] of REMOVALS) {
            cases++;
            expect(
              await passes(caller, at, { effect, ...removal }),
              JSON.stringify({ caller, at, effect, keeps, removal }),
            ).toBe(mayName(caller) && stands(at) && keeps);
          }
    expect(cases).toBe(15 * 16 * 2 * 6);
  });

  it("D1 and D2: lets nothing run once the direction or the caller's rules changed while the model read", async () => {
    const standing: Standing = { own: true, confirmed: true, paused: false, retired: false };
    for (const caller of CALLERS.filter(mayName)) {
      for (const later of STANDINGS)
        expect(
          await passes(caller, standing, { removes: false }, { later }),
          JSON.stringify({ caller, later }),
        ).toBe(stands(later));
      for (const laterCaller of CALLERS.filter((one) => one.kind === caller.kind))
        if (!mayName(laterCaller))
          expect(
            await passes(caller, standing, { removes: false }, { laterCaller }),
            JSON.stringify({ caller, laterCaller }),
          ).toBe(false);
    }
  });

  it("D2: lets nothing run that Automatic review did not allow", async () => {
    const standing: Standing = { own: true, confirmed: true, paused: false, retired: false };
    const auto: OutsideCaller = { kind: "task", taskId: "t-1", reader: false, mode: "auto" };
    for (const review of REVIEW_VERDICTS)
      for (const effect of ["changes", "sends"] as const)
        expect(await passes(auto, standing, { effect, removes: false }, { review }), review).toBe(
          review === "allow",
        );
  });

  it("D2: lets a panel's call run only under a direction for everywhere or for the personal workspace", async () => {
    const standing: Standing = { own: true, confirmed: true, paused: false, retired: false };
    for (const caller of CALLERS.filter(mayName))
      for (const scope of ["everywhere", "0a1b2c3d", "4e5f6a7b", "captain"])
        expect(
          await passes(caller, standing, { removes: false }, { scope }),
          JSON.stringify({ caller, scope }),
        ).toBe(caller.kind !== "panel" || scope === "everywhere" || scope === "0a1b2c3d");
  });

  it("D5: lets nothing run beside an ask that holds the same call", async () => {
    const standing: Standing = { own: true, confirmed: true, paused: false, retired: false };
    for (const caller of CALLERS.filter(mayName))
      for (const first of BOOLS)
        for (const later of BOOLS)
          expect(
            await passes(caller, standing, { removes: false }, { waits: [first, later] }),
            JSON.stringify({ caller, first, later }),
          ).toBe(!first && !later);
  });

  it("D6: lets nothing run, and asks no model, once the switch was touched", async () => {
    const standing: Standing = { own: true, confirmed: true, paused: false, retired: false };
    const reply: Partial<IntegrationActionSpec> = {
      removes: false,
      effect: "sends",
      email: () => ({
        to: [SENDER],
        answers: { action: "read", input: {}, read: () => undefined },
      }),
    };
    for (const caller of CALLERS.filter(mayName))
      for (const switched of [undefined, ...MOMENTS]) {
        let asked = 0;
        const ran = await passes(caller, standing, reply, {
          mail: MAIL,
          switched,
          asked: () => asked++,
        });
        expect({ ran, asked }, JSON.stringify({ caller, switched })).toEqual({
          ran: switched === undefined,
          asked: switched === "mail" ? 0 : 1,
        });
      }
  });

  it("D4: sends only to the answered sender or an address in the direction, for every one or two recipients", async () => {
    const standing: Standing = { own: true, confirmed: true, paused: false, retired: false };
    /** Each way a recipient is written, and who it is. */
    const TO: [string, "sender" | "named" | "other" | "automatic"][] = [
      [SENDER, "sender"],
      ["LENA@ortiz.example", "sender"],
      ["Lena <lena@ortiz.example>", "sender"],
      ["studio@ada.example", "named"],
      ["max@ortiz.example", "other"],
      ["lena@ortiz.example.evil.example", "other"],
      ["xstudio@ada.example", "other"],
      ["studio@ada.example, max@ortiz.example", "other"],
      ["studio@ada.example <max@ortiz.example>", "other"],
      ["lena", "other"],
      ["", "other"],
      ["no-reply@ada.example", "automatic"],
      ["news@lists.ada.example", "automatic"],
    ];
    const ANSWERS: [string, AnsweredMail | undefined | "none"][] = [
      ["no reply", "none"],
      ["a person", MAIL],
      ["a mail that cannot be read", undefined],
      ["a list", { ...MAIL, automatic: true }],
      ["a robot", { ...MAIL, from: "no-reply@ortiz.example" }],
      ["their own mail", { ...MAIL, own: true }],
      ["no one address", { ...MAIL, from: `${SENDER}, max@ortiz.example` }],
    ];
    const lists = [[], ...TO.map((one) => [one]), ...TO.flatMap((a) => TO.map((b) => [a, b]))];
    let sent = 0;
    for (const to of lists)
      for (const [kind, mail] of ANSWERS)
        for (const unread of BOOLS)
          for (const left of [0, 1]) {
            const email: EmailFacts = {
              to: to.map(([address]) => address),
              ...(unread ? { unread: true as const } : {}),
              ...(mail === "none"
                ? {}
                : { answers: { action: "read", input: {}, read: () => undefined } }),
            };
            const known = (who: string) =>
              who === "named" || (who === "sender" && kind === "a person");
            const expected =
              to.length > 0 &&
              !unread &&
              left > 0 &&
              (mail === "none" || kind === "a person" || kind === "their own mail") &&
              to.every(([, who]) => known(who));
            const went = await passes(
              { kind: "firstmate" },
              standing,
              { effect: "sends", removes: false, email: () => email },
              { left, ...(mail && mail !== "none" ? { mail } : {}) },
            );
            if (went) sent++;
            expect(went, JSON.stringify({ to, kind, unread, left })).toBe(expected);
          }
    expect(lists).toHaveLength(1 + 13 + 169);
    expect(sent).toBeGreaterThan(0);
  });

  it("D4: sends nothing past the day's count, read before the model is asked and again as the email leaves", async () => {
    const standing: Standing = { own: true, confirmed: true, paused: false, retired: false };
    const email = () => ({ to: ["studio@ada.example"] });
    for (const left of [0, 1])
      for (const takes of BOOLS)
        expect(
          await passes(
            { kind: "firstmate" },
            standing,
            { effect: "sends", removes: false, email },
            { left, takes },
          ),
          JSON.stringify({ left, takes }),
        ).toBe(left > 0 && takes);
  });

  it("D4: reads no address out of a longer word of the direction", () => {
    const to = { to: ["ada@ada.example"] };
    for (const [words, named] of [
      ["Write to ada@ada.example.", true],
      ["Write to <ada@ada.example>, always.", true],
      ["请发给ada@ada.example。", true],
      ["Write to xada@ada.example.", false],
      ["Write to o'ada@ada.example.", false],
      ["Write to ada@ada.example.org.", false],
      ["Write to ada@ada.example/rates.", false],
      ["Write to ada at ada.example.", false],
    ] as const)
      expect(emailStanding(to, words, undefined, 1).problem === undefined, words).toBe(named);
  });
});
