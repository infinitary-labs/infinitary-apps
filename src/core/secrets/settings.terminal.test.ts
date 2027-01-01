import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { asAView } from "../askedFromAView";
import { offerCode } from "./approvals";
import { SECRET_APPROVER_FROM_CONTROLLER, SIGNED_SECRET_UPKEEP } from "./fromAWindow";
import { ProtectedSecrets } from "./protected";
import { SecretsSettings } from "./settings";
import { APPROVER_BY_TERMINAL } from "./terminalEnrollments";

/**
 * docs/secrets.md, "Confirming a phone in the terminal", through Secrets as
 * the app opens it: a home no computer can confirm for takes its first
 * approving phone from an administrator's statement, before it kept any
 * secret. terminalEnrollments.bounded.test.ts holds the rule in every order.
 */

const PHONE = "3B9E1D52-7A4C-4F18-8D6E-2C5A9F0B7E41";
const PAIRED = "paired-phone";
const STUDIO = { id: "studio-mac", name: "Studio Mac", approves: true };
const DESK = { id: "desk-linux", name: "Desk Linux", approves: false };
const COMMAND = "infinitary approve-phone";

function home() {
  const dir = scratchDir("secrets-terminal-");
  const custody = disposableCustody();
  const cards: string[] = [];
  const told: string[] = [];
  let computer: typeof STUDIO | undefined;
  let file: string | undefined;
  let confirms = false;
  const settings = new SecretsSettings({
    open: (initialize) =>
      ProtectedSecrets.open({
        dir,
        custody,
        initialize,
        environment: () => ({}),
        authentication: { available: async () => confirms, confirm: async () => false },
      }),
    raise: (card) => {
      cards.push(card.id);
    },
    withdraw: () => {},
    changed: () => {},
    paired: () => [PAIRED, ...(computer ? [computer.id] : [])],
    controller: (id) => id === computer?.id,
    approvingComputer: (id) => id === computer?.id && computer.approves,
    computerName: (id) => (id === computer?.id ? computer.name : undefined),
    approvingPhone: (paired) => paired === PAIRED,
    terminal: {
      command: async () => COMMAND,
      user: { uid: 501, platform: "linux" },
      read: async (path) => (path === "/run/infinitary/approve-501" ? file : undefined),
    },
    approvedInTerminal: (label) => told.push(label),
  });
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    .publicKey.export({ format: "der", type: "spki" })
    .toString("base64");
  const from = <T>(work: () => T, view = PAIRED, changes: string[] = [APPROVER_BY_TERMINAL]) =>
    asAView(work, { view, changes });
  return {
    settings,
    cards,
    told,
    key,
    from,
    offer: () => from(() => settings.enroll({ device: PHONE, label: "My phone", key })),
    shown: () => from(() => settings.approvals(PHONE)),
    waiting: async () => {
      const answer = await settings.terminal.waiting();
      return answer.state === "waiting" ? answer.phones : answer;
    },
    state: (text: string | undefined) => {
      file = text;
    },
    computer: (joined: typeof STUDIO | undefined) => {
      computer = joined;
    },
    confirms: () => {
      confirms = true;
    },
  };
}

describe("a home no computer can confirm for", () => {
  it("shows the phone a line and a code, and approves it on the administrator's statement", async () => {
    const f = home();
    expect((await f.shown()).terminal).toEqual({ command: COMMAND });
    await f.offer();
    const shown = await f.shown();
    expect(shown).toMatchObject({ offered: true, device: null, terminal: { command: COMMAND } });
    const [phone] = (await f.waiting()) as { label: string; code: string; statement: string }[];
    expect(phone).toMatchObject({
      label: "My phone",
      code: offerCode(f.key, shown.terminal?.offer?.nonce ?? ""),
    });
    expect(f.cards).toEqual([]);

    expect(await f.settings.terminal.confirm()).toBe(false);
    f.state(phone?.statement);
    expect(await f.settings.terminal.confirm()).toBe(true);
    expect(await f.shown()).toMatchObject({
      offered: false,
      device: { label: "My phone", key: f.key },
      approvers: ["My phone"],
    });
    expect(f.told).toEqual(["My phone"]);
    // The file still holds the statement, which approves nothing a second time.
    expect(await f.settings.terminal.confirm()).toBe(false);
  });

  it("leaves it to a computer that can confirm, also for a statement already written", async () => {
    const f = home();
    await f.offer();
    const [phone] = (await f.waiting()) as { statement: string }[];
    f.state(phone?.statement);
    f.computer(STUDIO);
    expect((await f.shown()).terminal).toBeUndefined();
    expect(await f.waiting()).toEqual({ state: "computer", computer: "Studio Mac" });
    expect(await f.settings.terminal.confirm()).toBe(false);
    expect((await f.settings.view()).devices).toEqual([]);
  });

  it("leaves it to the home once it can confirm the person, also for a statement already written", async () => {
    const f = home();
    await f.offer();
    const [phone] = (await f.waiting()) as { statement: string }[];
    f.state(phone?.statement);
    f.confirms();
    expect((await f.shown()).terminal).toBeUndefined();
    expect(await f.waiting()).toEqual({ state: "here" });
    expect(await f.settings.terminal.confirm()).toBe(false);
    expect((await f.settings.view()).devices).toEqual([]);
  });

  // docs/secrets.md, "Setting up from a computer that controls it": any controlling computer, a Linux one too,
  // confirms the first approving device, and after that only a Mac or Windows PC.
  it("leaves the first phone to a Linux computer that controls it, and the next to the terminal", async () => {
    const f = home();
    await f.offer();
    const [phone] = (await f.waiting()) as { statement: string }[];
    f.state(phone?.statement);
    f.computer(DESK);
    expect((await f.shown()).terminal).toBeUndefined();
    expect(await f.waiting()).toEqual({ state: "computer", computer: "Desk Linux" });
    expect(await f.settings.terminal.confirm()).toBe(false);

    const desk = <T>(work: () => T) =>
      f.from(work, DESK.id, [SECRET_APPROVER_FROM_CONTROLLER, SIGNED_SECRET_UPKEEP]);
    await desk(() => f.settings.action({ kind: "ask-phone", paired: PAIRED }));
    await f.offer();
    const pass = (await desk(() => f.settings.approvals("desk-key"))).confirmHere?.[0]?.pass ?? "";
    expect(await desk(() => f.settings.confirmEnrollment({ pass }))).toEqual({ saved: true });
    expect((await f.shown()).device).toMatchObject({ label: "My phone", key: f.key });
    expect(f.told).toEqual([]);

    expect((await f.shown()).terminal).toMatchObject({ command: COMMAND });
  });

  it("takes no key from anything but a paired approving phone that shows the code", async () => {
    const f = home();
    const ask = () => f.settings.enroll({ device: PHONE, label: "A program", key: f.key });
    await ask();
    await f.from(ask, "paired-computer");
    await f.from(ask, PAIRED, []);
    expect(await f.waiting()).toEqual([]);
  });
});
