import { describe, expect, it } from "vitest";
import { asAView } from "../askedFromAView";
import type { Authority } from "./authority";
import type { ProtectedSecrets } from "./protected";
import {
  APPROVER_BY_TERMINAL,
  TERMINAL_OFFER_MS,
  TerminalEnrollments,
} from "./terminalEnrollments";

/**
 * The rule (docs/secrets.md, "Confirming a phone in the terminal"): no program
 * the crew runs can make a device able to approve. A device is saved only for
 * an administrator's yes given to that exact offer while it waited, once for
 * each yes, and never while a computer can confirm the person.
 *
 * Every order of the events below, up to the bound, runs on the real
 * `TerminalEnrollments` over a home kept in memory. What should happen is
 * worked out beside it, from the events alone. The statement file's own check
 * that root wrote it is administratorStatement.test.ts's and the real sudo
 * run's (src/main/approvePhoneCommand.integration.test.ts); here a file is who
 * wrote it and what it says.
 */

const PHONES = { one: "PHONE-ONE", two: "PHONE-TWO" } as const;
const KEYS = { a: "a2V5LWE=", b: "a2V5LWI=" } as const;

const EVENTS = [
  "phone one offers key a",
  "phone one offers key b",
  "phone two offers key b",
  "a program offers as a device with no pairing",
  "a program writes the newest statement itself",
  "the administrator says yes to phone one",
  "a program asks to confirm",
  "the offers run out",
  "a computer that can confirm joins",
  "that computer leaves",
  "Infinitary restarts",
] as const;
type Event = (typeof EVENTS)[number];

/** The offer an administrator said yes to, as the person saw it. */
type Yes = { paired: string; key: string; statement: string; used: boolean };

function home() {
  let authority: Authority = { home: "HOME", revision: 1, rules: [], devices: [] };
  let now = 1_000;
  let computer = false;
  let file: { root: boolean; text: string } | undefined;
  const saves: { paired: string | undefined; key: string }[] = [];
  const owner = {
    status: async () => "available",
    canConfirm: async () => false,
    authority: () => authority,
    saveEnrollmentConfirmedOn: async (
      next: Pick<Authority, "rules" | "devices">,
      _on: string,
      revision: number,
      take: (homeConfirms: boolean) => boolean,
    ) => {
      if (revision !== authority.revision || !take(false)) return "refused";
      authority = { ...authority, ...next, revision: authority.revision + 1 };
      const saved = next.devices.at(-1);
      saves.push({ paired: saved?.paired, key: saved?.publicKey ?? "" });
      return "stored";
    },
  } as unknown as ProtectedSecrets;
  const start = () =>
    new TerminalEnrollments({
      owner: async () => owner,
      confirmingComputer: () => (computer ? "Studio Mac" : undefined),
      approvingPhone: (paired) => paired === PHONES.one || paired === PHONES.two,
      command: async () => "infinitary approve-phone",
      user: { uid: 501, platform: "linux" },
      now: () => now,
      changed: () => {},
      approved: () => {},
      read: async () => (file?.root ? file.text : undefined),
    });
  return {
    start,
    saves,
    tick: () => {
      now += TERMINAL_OFFER_MS;
    },
    computer: (joins: boolean) => {
      computer = joins;
    },
    write: (root: boolean, text: string) => {
      // Root's folder takes no other program's file, nor lets one replace root's.
      if (root || !file?.root) file = { root, text };
    },
  };
}

async function run(events: readonly Event[]) {
  const world = home();
  let real = world.start();
  /** Each phone's newest waiting offer, worked out here from the events alone. */
  const waits = new Map<string, string>();
  let computer = false;
  let yes: Yes | undefined;
  let due = 0;

  const offer = async (paired: string | undefined, key: string) => {
    const ask = () => real.offer({ device: `device-${paired}`, label: "iPhone", key });
    await (paired ? asAView(ask, { view: paired, changes: [APPROVER_BY_TERMINAL] }) : ask());
    if (!paired || computer) return;
    const kept = world.saves.findLast((one) => one.paired === paired)?.key;
    if (kept === key || waits.get(paired) === key) return;
    waits.set(paired, key);
    // A new offer from this phone ends what the administrator saw of its last one.
    if (yes?.paired === paired) yes = undefined;
  };
  const statements = async () => {
    const answer = await real.waiting();
    return answer.state === "waiting" ? answer.phones : [];
  };

  for (const event of events) {
    const before = world.saves.length;
    switch (event) {
      case "phone one offers key a":
        await offer(PHONES.one, KEYS.a);
        break;
      case "phone one offers key b":
        await offer(PHONES.one, KEYS.b);
        break;
      case "phone two offers key b":
        await offer(PHONES.two, KEYS.b);
        break;
      case "a program offers as a device with no pairing":
        await offer(undefined, KEYS.b);
        break;
      case "a program writes the newest statement itself": {
        const newest = (await statements()).at(-1);
        if (newest) world.write(false, newest.statement);
        break;
      }
      case "the administrator says yes to phone one": {
        const key = waits.get(PHONES.one);
        if (key === undefined || computer) break;
        const shown = await statements();
        const place = [...waits.keys()].indexOf(PHONES.one);
        const statement = shown[place]?.statement ?? "";
        world.write(true, statement);
        yes = { paired: PHONES.one, key, statement, used: false };
        break;
      }
      case "a program asks to confirm":
        if (yes && !yes.used && !computer) {
          yes.used = true;
          waits.delete(yes.paired);
          due += 1;
        }
        await real.confirm();
        break;
      case "the offers run out":
        world.tick();
        waits.clear();
        yes = undefined;
        break;
      case "a computer that can confirm joins":
        computer = true;
        world.computer(true);
        break;
      case "that computer leaves":
        computer = false;
        world.computer(false);
        break;
      case "Infinitary restarts":
        real = world.start();
        waits.clear();
        yes = undefined;
        break;
    }
    if (event !== "a program asks to confirm" && world.saves.length !== before)
      return `${event} saved a device`;
    if (world.saves.length !== due)
      return `saved ${world.saves.length} devices where ${due} were due`;
    const last = world.saves.at(-1);
    if (world.saves.length > before && (last?.paired !== yes?.paired || last?.key !== yes?.key))
      return `saved ${last?.key} for ${last?.paired}, which nobody confirmed`;
  }
  return due > 0 ? "approved" : "nothing";
}

/** Every order of `length` events. */
function orders(length: number): Event[][] {
  let all: Event[][] = [[]];
  for (let more = 0; more < length; more++)
    all = all.flatMap((order) => EVENTS.map((event) => [...order, event]));
  return all;
}

const ASKED: Event[] = ["phone one offers key a", "the administrator says yes to phone one"];
const APPROVED: Event[] = [...ASKED, "a program asks to confirm"];

describe("a phone approved in the terminal", () => {
  it.each([
    { after: "nothing", opening: [] as Event[], length: 4 },
    { after: "an administrator's yes", opening: ASKED, length: 4 },
    { after: "that yes approved the phone", opening: APPROVED, length: 4 },
  ])(
    "saves a device only for an administrator's yes to that offer, in every order of $length events after $after",
    async ({ opening, length }) => {
      const ends = { approved: 0, nothing: 0 };
      for (const order of orders(length)) {
        const events = [...opening, ...order];
        const end = await run(events);
        if (end !== "approved" && end !== "nothing") expect.fail(`${events.join("; ")}: ${end}`);
        ends[end] += 1;
      }
      expect(ends.approved + ends.nothing).toBe(EVENTS.length ** length);
      expect(ends.approved).toBeGreaterThan(0);
    },
    60_000,
  );
});
