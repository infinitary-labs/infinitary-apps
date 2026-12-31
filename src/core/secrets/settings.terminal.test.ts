import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { asAView } from "../askedFromAView";
import { offerCode } from "./approvals";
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
const COMMAND = "infinitary approve-phone";

function home() {
  const dir = scratchDir("secrets-terminal-");
  const custody = disposableCustody();
  const cards: string[] = [];
  const told: string[] = [];
  let computer: string | undefined;
  let file: string | undefined;
  const settings = new SecretsSettings({
    open: (initialize) =>
      ProtectedSecrets.open({
        dir,
        custody,
        initialize,
        environment: () => ({}),
        authentication: { available: async () => false, confirm: async () => false },
      }),
    raise: (card) => {
      cards.push(card.id);
    },
    withdraw: () => {},
    changed: () => {},
    confirmingComputer: () => computer,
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
    computer: (name: string | undefined) => {
      computer = name;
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
    f.computer("Studio Mac");
    expect((await f.shown()).terminal).toBeUndefined();
    expect(await f.waiting()).toEqual({ state: "computer", computer: "Studio Mac" });
    expect(await f.settings.terminal.confirm()).toBe(false);
    expect((await f.settings.view()).devices).toEqual([]);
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
