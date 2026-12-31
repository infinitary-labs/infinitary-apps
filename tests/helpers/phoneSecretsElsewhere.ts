import { generateKeyPairSync } from "node:crypto";
import type { Core } from "@core/index";
import type { TerminalHost } from "@core/secrets/terminalEnrollments";
import { SECRET_DEVICE_WORDS, SECRETS_WORDS } from "@shared/secrets";
import { approvePhone } from "../../src/main/approvePhoneCommand";

/** The other device set up to approve while the test home cannot confirm the person. */
const IPAD = { device: "6F2C8A31-4B7E-4D90-9A15-3E8B7C2D1F64", label: "Planning iPad" };

/**
 * INF-9917, grown from outside report #347: the test home as a computer that
 * cannot confirm the person, such as a headless Linux start, with another
 * device already set up to approve there. `confirms` is what the home's
 * confirmation stand-in answers when Secrets asks whether it can confirm now.
 */
export const phoneSecretsElsewhere = {
  confirms: true,
  /** The home's own confirmation stand-in: it says yes, and `asked` counts each ask. */
  authentication(asked: () => void) {
    return {
      available: async () => this.confirms,
      confirm: async () => {
        asked();
        return true;
      },
    };
  },
  /**
   * `secrets-cannot-confirm` sets that device up while the home still can
   * confirm, as the person did before the headless start, then stops
   * confirming; `secrets-can-confirm` confirms again and stops that device's
   * approvals, so the rest of the part reads only this phone's.
   */
  async command(core: Core, route: string): Promise<unknown> {
    if (route === "POST secrets-cannot-confirm") {
      const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
        .publicKey.export({ format: "der", type: "spki" })
        .toString("base64");
      await core.services.secrets.enroll({ ...IPAD, key });
      await press(core, `card-secrets-enroll-${IPAD.device}`, SECRET_DEVICE_WORDS.confirm);
      this.confirms = false;
      return { approver: IPAD.label };
    }
    if (route === "POST secrets-can-confirm") {
      this.confirms = true;
      return { devices: await stopApprovals(core, IPAD.device) };
    }
    // docs/secrets.md, "Confirming a phone in the terminal": a home no computer can confirm for, with nothing
    // set up to approve there. This phone's approvals are stopped first, while the home still can confirm.
    if (route === "POST secrets-terminal") {
      const { devices } = await core.services.secrets.view();
      let left = devices.length;
      for (const { device } of devices) left = await stopApprovals(core, device);
      this.confirms = false;
      terminalHost(core).changed();
      return { devices: left };
    }
    // The person runs the line this phone shows, says the codes match and confirms as an administrator. The
    // command and its check of the statement are the real ones; sudo and root's file are stand-ins here, and
    // the system's own are src/main/approvePhoneCommand.integration.test.ts's.
    if (route === "POST secrets-terminal-confirm") {
      const { terminal } = core.services.secrets;
      let file: string | undefined;
      terminalHost(core).read = async () => file;
      const said: string[] = [];
      const code = await approvePhone([], {
        uid: process.getuid?.() ?? 0,
        platform: process.platform,
        terminal: true,
        waiting: () => terminal.waiting(),
        confirm: () => terminal.confirm(),
        say: (line) => said.push(line),
        ask: async () => "yes",
        sudo: async () => "/usr/bin/sudo",
        run: async (_sudo, args) => {
          if (args.includes("-n")) return 1;
          file = args.at(-1);
          return 0;
        },
        now: Date.now,
        pause: async () => {},
      });
      return {
        exit: code,
        said,
        code: said.join("\n").match(/\d{4} \d{4}/)?.[0] ?? null,
        devices: (await core.services.secrets.view()).devices,
      };
    }
    return undefined;
  },
};

function terminalHost(core: Core): TerminalHost {
  return (core.services.secrets.terminal as unknown as { host: TerminalHost }).host;
}

/**
 * Stops one device's approvals and says how many are left. Stop approvals asks on the device's row in
 * Settings, never on a card, so this answers it there with the pass the view carries, as the Settings page does.
 */
async function stopApprovals(core: Core, device: string): Promise<number> {
  const { question } = await core.services.secrets.action({ kind: "forget-device", device });
  if (question?.confirm.label !== SECRETS_WORDS.stopApprovals)
    throw new Error(`No ${SECRETS_WORDS.stopApprovals} question is waiting on this computer`);
  await core.services.secrets.action({ kind: "answer", pass: question.confirm.pass });
  return (await core.services.secrets.view()).devices.length;
}

/** The person's click on the home's own card whose id starts with `card` and offers `label`. */
async function press(core: Core, card: string, label: string): Promise<void> {
  const shown = (await core.dispatch("inf:cards:list", [])).find(
    (one) => one.id.startsWith(card) && one.actions.some((action) => action.label === label),
  );
  const action = shown?.actions.find((one) => one.label === label);
  if (!shown || !action) throw new Error(`No card offering ${label} is waiting on this computer`);
  let stop = () => {};
  let timer: NodeJS.Timeout | undefined;
  // The click returns before its decision ends; Secrets says it changed once the device list is saved.
  const changed = new Promise<void>((resolve, reject) => {
    stop = core.events.subscribe((channel) => {
      if (channel === "inf:secrets:changed") resolve();
    });
    timer = setTimeout(() => reject(new Error(`${label} did not end on this computer`)), 20_000);
  });
  try {
    await core.dispatch("inf:cards:act", [shown.id, action.id, "chrome"]);
    await changed;
  } finally {
    clearTimeout(timer);
    stop();
  }
}
