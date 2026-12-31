import { administratorStatement, statementScript } from "@core/secrets/administratorStatement";
import * as m from "@shared/i18n/messages.generated";
import type { ApproveCommandAnswer } from "@shared/phoneLink";
import { describe, expect, it } from "vitest";
import { type ApprovePhoneDeps, approvePhone, approvePhoneCommand } from "./approvePhoneCommand";

/**
 * docs/secrets.md, "Confirming a phone in the terminal": what `infinitary
 * approve-phone` shows, asks and runs. The real sudo and the running app are
 * approvePhoneCommand.integration.test.ts's.
 */

const statement = (nonce: string) =>
  administratorStatement({
    home: "HOME",
    uid: 501,
    paired: "PAIRED",
    device: "DEVICE",
    label: "My phone",
    key: "a2V5",
    nonce,
  });
const phone = (label: string, code: string, nonce = label) => ({
  label,
  code,
  statement: statement(nonce),
  expires: 10_000,
});

function terminal(
  answer: ApproveCommandAnswer,
  from: { typed?: string[]; sudo?: "password" | "free" | "refuses" | "none"; saves?: number } = {},
) {
  const said: string[] = [];
  const ran: { args: readonly string[]; shown: boolean }[] = [];
  const typed = [...(from.typed ?? ["yes"])];
  const sudo = from.sudo ?? "password";
  let asked = 0;
  let now = 0;
  const deps: ApprovePhoneDeps = {
    uid: 501,
    platform: "linux",
    terminal: true,
    waiting: async () => answer,
    confirm: async () => {
      asked += 1;
      return asked >= (from.saves ?? 1);
    },
    say: (line) => said.push(line),
    ask: async (question) => {
      said.push(question);
      return typed.shift() ?? "";
    },
    sudo: async () => (sudo === "none" ? undefined : "/usr/bin/sudo"),
    run: async (_program, args, shown) => {
      ran.push({ args, shown });
      if (args.includes("-n")) return sudo === "free" ? 0 : 1;
      return sudo === "refuses" ? 1 : 0;
    },
    now: () => now,
    pause: async () => {
      now += 2_000;
    },
  };
  return { deps, said, ran, asked: () => asked };
}

const one = { state: "waiting", phones: [phone("My phone", "1234 5678")] } as const;
const answered = (answer: object) => answer as ApproveCommandAnswer;

describe("infinitary approve-phone", () => {
  it("is the word after Chromium's switches", () => {
    expect(approvePhoneCommand(["Infinitary", "--no-sandbox", "approve-phone"], false)).toEqual([]);
    expect(approvePhoneCommand(["Infinitary", "link"], false)).toBeNull();
  });

  it("shows the code, then has sudo write that phone's statement once the person says yes", async () => {
    const t = terminal(answered(one));
    expect(await approvePhone([], t.deps)).toBe(0);
    expect(t.said).toEqual([
      m.terminalApproveAsks({ device: "My phone" }),
      "\n  1234 5678\n",
      m.terminalApproveSame({ yes: "yes" }),
      m.terminalApprovePassword(),
      m.terminalApproveDone({ device: "My phone" }),
    ]);
    // -k asks for the password again, whatever was typed a moment ago.
    expect(t.ran.at(-1)).toEqual({
      args: [
        "-k",
        "/bin/sh",
        "-c",
        statementScript("/run/infinitary", 501),
        "approve-phone",
        statement("My phone"),
      ],
      shown: true,
    });
  });

  it("runs nothing as root unless the person says yes", async () => {
    const t = terminal(answered(one), { typed: ["y"] });
    expect(await approvePhone([], t.deps)).toBe(1);
    expect(t.ran.filter(({ shown }) => shown)).toEqual([]);
    expect(t.said.at(-1)).toBe(m.terminalApproveStopped());
  });

  it("says before asking that it protects less where sudo asks no password", async () => {
    const t = terminal(answered(one), { sudo: "free" });
    expect(await approvePhone([], t.deps)).toBe(0);
    const [warned, asked] = [m.terminalApproveNoPassword(), m.terminalApproveSame({ yes: "yes" })];
    expect(t.said.indexOf(warned)).toBeGreaterThan(0);
    expect(t.said.indexOf(asked)).toBeGreaterThan(t.said.indexOf(warned));
    expect(t.said).not.toContain(m.terminalApprovePassword());
  });

  it.each(["none", "refuses"] as const)(
    "gives an administrator's line and waits for it where this account's sudo is %s",
    async (sudo) => {
      const t = terminal(answered(one), { sudo, saves: 3 });
      expect(await approvePhone([], t.deps)).toBe(0);
      expect(t.said).toContain(
        `\n  sudo /bin/sh -c '${statementScript("/run/infinitary", 501)}' approve-phone '${statement("My phone")}'\n`,
      );
      expect(t.asked()).toBe(3);

      const never = terminal(answered(one), { sudo, saves: 100 });
      expect(await approvePhone([], never.deps)).toBe(1);
      expect(never.said.at(-1)).toBe(m.terminalApproveNotSaved());
    },
  );

  it("confirms the phone whose number the person types, and none for another answer", async () => {
    const both = answered({
      state: "waiting",
      phones: [phone("One", "1111 1111"), phone("Two", "2222 2222")],
    });
    const second = terminal(both, { typed: ["2", "yes"] });
    expect(await approvePhone([], second.deps)).toBe(0);
    expect(second.ran.at(-1)?.args.at(-1)).toBe(statement("Two"));
    const neither = terminal(both, { typed: ["3", "yes"] });
    expect(await approvePhone([], neither.deps)).toBe(1);
    expect(neither.ran).toEqual([]);
  });

  it("prints no control or direction character a phone put in its name", async () => {
    const t = terminal(answered({ state: "waiting", phones: [phone("A\x1b[2J\u202Eb", "1 2")] }));
    await approvePhone([], t.deps);
    expect(t.said[0]).toBe(m.terminalApproveAsks({ device: "A [2J b" }));
  });

  it("says why nothing can be confirmed here, and runs nothing", async () => {
    const refusals = [
      [{ state: "waiting", phones: [] }, m.terminalApproveNone()],
      [{ state: "here" }, m.terminalApproveHere()],
      [
        { state: "computer", computer: "Studio Mac" },
        m.terminalApproveComputer({ computer: "Studio Mac" }),
      ],
      [{ state: "root" }, m.terminalApproveRoot()],
      [{ state: "unavailable" }, m.terminalApproveUnavailable()],
      [{ state: "unsupported" }, m.terminalApproveUnsupported()],
      // An app that answers with something else puts nothing on root's command line.
      [
        { state: "waiting", phones: [{ ...one.phones[0], statement: "$(id)" }] },
        m.terminalApproveStopped(),
      ],
    ] as const;
    for (const [answer, line] of refusals) {
      const t = terminal(answered(answer));
      expect(await approvePhone([], t.deps)).toBe(1);
      expect(t.said.at(-1)).toBe(line);
      expect(t.ran).toEqual([]);
    }
    const piped = terminal(answered(one));
    expect(await approvePhone([], { ...piped.deps, terminal: false })).toBe(1);
    expect(piped.said).toEqual([m.terminalApproveNeedsTerminal()]);
  });
});
