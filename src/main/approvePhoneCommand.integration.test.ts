import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { asAView } from "@core/askedFromAView";
import { PhoneDoor } from "@core/devices/phoneDoor";
import { statementDir, statementFile, statementScript } from "@core/secrets/administratorStatement";
import { ProtectedSecrets } from "@core/secrets/protected";
import { SecretsSettings } from "@core/secrets/settings";
import { APPROVER_BY_TERMINAL } from "@core/secrets/terminalEnrollments";
import { PHONE_DOOR_FOLDER } from "@shared/phoneLink";
import { afterEach, describe, expect, it } from "vitest";
import { disposableCustody } from "../../tests/helpers/disposableCustody";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { approvePhone, thisComputer } from "./approvePhoneCommand";

/**
 * docs/secrets.md, "Confirming a phone in the terminal", end to end on this
 * system: the running app's door, the command, the system's own sudo and the
 * file it writes as root. It writes one file in root's own folder, so it runs
 * only on a check's computer whose account may, never on a person's own.
 */

const uid = process.getuid?.() ?? 0;
const dir = statementDir(process.platform);
const file = dir && statementFile(dir, uid);

function administers(): boolean {
  if (!process.env.CI || uid === 0) return false;
  try {
    execFileSync("sudo", ["-n", "true"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}
const ADMINISTERS = administers();

const PAIRED = "paired-phone";
const doors: PhoneDoor[] = [];
afterEach(() => {
  for (const door of doors.splice(0)) door.close();
  if (ADMINISTERS && file) execFileSync("sudo", ["-n", "rm", "-f", file]);
});

async function home() {
  const folder = scratchDir("secrets-approve-phone-");
  const custody = disposableCustody();
  const settings = new SecretsSettings({
    open: (initialize) =>
      ProtectedSecrets.open({
        dir: join(folder, "secrets"),
        custody,
        initialize,
        environment: () => ({}),
        authentication: { available: async () => false, confirm: async () => false },
      }),
    raise: () => {},
    withdraw: () => {},
    changed: () => {},
    approvingPhone: (paired) => paired === PAIRED,
    terminal: {
      command: async () => "infinitary approve-phone",
      user: { uid, platform: process.platform },
    },
  });
  doors.push(
    await PhoneDoor.open({
      dir: join(folder, PHONE_DOOR_FOLDER),
      invite: () => {
        throw new Error("No link is asked for here.");
      },
      listening: async () => {},
      approvals: () => settings.terminal,
    }),
  );
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    .publicKey.export({ format: "der", type: "spki" })
    .toString("base64");
  await asAView(() => settings.enroll({ device: "PHONE", label: "My phone", key }), {
    view: PAIRED,
    changes: [APPROVER_BY_TERMINAL],
  });
  const said: string[] = [];
  const command = {
    ...thisComputer(folder),
    terminal: true,
    say: (line: string) => {
      said.push(line);
    },
    ask: async () => "yes",
  };
  return { settings, command, said, devices: async () => (await settings.view()).devices };
}

describe("infinitary approve-phone on this system", () => {
  it("is offered a check's computer whose account administers it", () => {
    if (process.env.RUNNER_ENVIRONMENT === "github-hosted" && dir) expect(ADMINISTERS).toBe(true);
  });

  it.runIf(ADMINISTERS)("approves the waiting phone through the system's own sudo", async () => {
    const f = await home();
    expect(await approvePhone([], f.command)).toBe(0);
    expect(await f.devices()).toMatchObject([{ label: "My phone" }]);
    expect(lstatSync(file ?? "")).toMatchObject({ uid: 0, gid: 0 });
  });

  it.runIf(ADMINISTERS)("counts nothing a program of this account does without root", async () => {
    const f = await home();
    const waiting = await f.command.waiting();
    const statement = waiting.state === "waiting" ? waiting.phones[0]?.statement : undefined;
    if (!statement || !file || !dir) throw new Error("No phone waits.");

    // Asking the door to confirm with no statement there.
    expect(await f.command.confirm()).toBe(false);
    // Making root's folder or its file: before an administrator ever ran the command, and after.
    if (!existsSync(dir)) expect(() => mkdirSync(dir)).toThrow();
    execFileSync("sudo", ["-n", "mkdir", "-p", dir]);
    expect(() => writeFileSync(file, statement)).toThrow();
    // The administrator's own lines without the administrator.
    expect(() =>
      execFileSync("/bin/sh", ["-c", statementScript(dir, uid), "approve-phone", statement], {
        stdio: "ignore",
      }),
    ).toThrow();
    expect(await f.command.confirm()).toBe(false);
    // An older statement root wrote, for an offer that is not this one.
    const older = `infinitary-approver/1 ${"0".repeat(64)}`;
    const asRoot = ["-n", "/bin/sh", "-c", statementScript(dir, uid), "approve-phone", older];
    execFileSync("sudo", asRoot);
    expect(await f.command.confirm()).toBe(false);
    // Moving that file away, or writing over it.
    expect(() => rmSync(file)).toThrow();
    expect(() => writeFileSync(file, statement)).toThrow();
    expect(await f.command.confirm()).toBe(false);
    expect(await f.devices()).toEqual([]);
  });

  it.runIf(ADMINISTERS)("counts no file this account owns in a folder root made", async () => {
    const f = await home();
    const waiting = await f.command.waiting();
    const statement = waiting.state === "waiting" ? waiting.phones[0]?.statement : undefined;
    if (!statement || !file || !dir) throw new Error("No phone waits.");
    const own = join(realpathSync(scratchDir("approve-phone-own-")), "statement");
    writeFileSync(own, `${statement}\n`);
    execFileSync("sudo", ["-n", "mkdir", "-p", dirname(file)]);
    execFileSync("sudo", ["-n", "cp", "-p", own, file]);
    expect(lstatSync(file).uid).toBe(uid);
    expect(await f.command.confirm()).toBe(false);
    expect(await f.devices()).toEqual([]);
  });
});
