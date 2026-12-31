import { spawn } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { hostEnv } from "@core/hostEnv";
import { hostPlatform } from "@core/platform";
import { STATEMENT, statementDir, statementScript } from "@core/secrets/administratorStatement";
import { APPROVE_PHONE } from "@core/secrets/terminalCommand";
import { formatTime } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import {
  APPROVE_COMMAND_PATH,
  APPROVE_CONFIRM_PATH,
  type ApproveCommandAnswer,
  approveCommandAnswerSchema,
  approveConfirmAnswerSchema,
} from "@shared/phoneLink";
import { trustedProgram } from "./host/linuxFreshAuthentication";
import { askRunningApp, LINK_WORDS, type NoDoor } from "./linkCommand";
import { commandWords } from "./workCommand";

/**
 * `infinitary approve-phone` (docs/secrets.md, "Confirming a phone in the
 * terminal"): shows the code of each phone waiting to approve secret uses
 * here and, once the person says theirs matches, has this computer's
 * administrator write the statement the running app looks for. This program
 * runs as the app's own user, so nothing it says counts by itself: sudo runs
 * a few lines of sh as root, never Infinitary.
 */

type Waiting = Extract<ApproveCommandAnswer, { state: "waiting" }>["phones"][number];

export type ApprovePhoneDeps = {
  uid: number;
  platform: string;
  terminal: boolean;
  waiting: () => Promise<ApproveCommandAnswer | { state: NoDoor }>;
  confirm: () => Promise<boolean>;
  say: (line: string) => void;
  ask: (question: string) => Promise<string>;
  /** sudo's own path, or nothing where none that only root can change is here. */
  sudo: () => Promise<string | undefined>;
  /** Runs a program to its end; `shown` gives it this terminal. */
  run: (program: string, args: readonly string[], shown: boolean) => Promise<number>;
  now: () => number;
  pause: () => Promise<void>;
};

export function approvePhoneCommand(argv: readonly string[], defaultApp: boolean): string[] | null {
  const words = commandWords(argv, defaultApp);
  return words?.[0] === APPROVE_PHONE ? words.slice(1) : null;
}

const YES = "yes";

/** A phone names itself, and its name reaches a terminal: no control or direction character passes. */
function printable(label: string): string {
  return label.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").trim();
}

export async function approvePhone(words: readonly string[], deps: ApprovePhoneDeps) {
  const stop = (line: string, code = 1) => {
    deps.say(line);
    return code;
  };
  if (words.length > 0)
    // i18n-exempt: the command line a person types
    return stop(`Usage: infinitary ${APPROVE_PHONE}\n${m.terminalApproveHelp()}`, 2);
  if (!deps.terminal) return stop(m.terminalApproveNeedsTerminal());
  const answer = await deps.waiting();
  if (answer.state !== "waiting") return stop(refusedWords(answer));
  const phone = await chosen(answer.phones, deps);
  if (phone === "none") return stop(m.terminalApproveNone());
  const dir = statementDir(deps.platform);
  // The statement goes on a command line: nothing but its own form passes.
  if (!phone || !dir || !STATEMENT.test(phone.statement)) return stop(m.terminalApproveStopped());

  const script = statementScript(dir, deps.uid);
  const asRoot = ["/bin/sh", "-c", script, APPROVE_PHONE, phone.statement];
  const sudo = await deps.sudo();
  const wrote = sudo !== undefined && (await confirmedHere(sudo, asRoot, deps));
  if (wrote === "stopped") return stop(m.terminalApproveStopped());
  let saved = wrote && (await deps.confirm());
  if (!wrote) {
    const time = formatTime(phone.expires, { hour: "2-digit", minute: "2-digit" });
    deps.say(m.terminalApproveOther({ time }));
    // i18n-exempt: the command line a person types
    deps.say(`\n  sudo /bin/sh -c '${script}' ${APPROVE_PHONE} '${phone.statement}'\n`);
    while (!saved && deps.now() < phone.expires) {
      await deps.pause();
      saved = await deps.confirm();
    }
  }
  return saved
    ? stop(m.terminalApproveDone({ device: printable(phone.label) }), 0)
    : stop(m.terminalApproveNotSaved());
}

/** Whether root wrote the statement, once this account's own sudo said yes. */
async function confirmedHere(
  sudo: string,
  asRoot: readonly string[],
  deps: ApprovePhoneDeps,
): Promise<boolean | "stopped"> {
  // -k with a command passes over a password typed a moment ago for something else.
  const passwordFree = (await deps.run(sudo, ["-k", "-n", "/bin/sh", "-c", ":"], false)) === 0;
  if (passwordFree) {
    deps.say(m.terminalApproveNoPassword());
    if (!(await agreed(deps))) return "stopped";
  } else {
    if (!(await agreed(deps))) return "stopped";
    deps.say(m.terminalApprovePassword());
  }
  return (await deps.run(sudo, ["-k", ...asRoot], true)) === 0;
}

async function agreed(deps: ApprovePhoneDeps): Promise<boolean> {
  return (await deps.ask(m.terminalApproveSame({ yes: YES }))).trim().toLowerCase() === YES;
}

async function chosen(
  phones: readonly Waiting[],
  deps: ApprovePhoneDeps,
): Promise<Waiting | "none" | undefined> {
  if (phones.length === 0) return "none";
  phones.forEach((phone, index) => {
    const number = phones.length > 1 ? `${index + 1}. ` : "";
    deps.say(number + m.terminalApproveAsks({ device: printable(phone.label) }));
    deps.say(`\n  ${phone.code}\n`);
  });
  if (phones.length === 1) return phones[0];
  const typed = (await deps.ask(m.terminalApproveWhich())).trim();
  return /^\d$/.test(typed) ? phones[Number(typed) - 1] : undefined;
}

function refusedWords(
  answer: Exclude<ApproveCommandAnswer, { state: "waiting" }> | { state: NoDoor },
): string {
  switch (answer.state) {
    case "not-running":
      return LINK_WORDS.notRunning.join("\n");
    case "no-answer":
      return LINK_WORDS.noAnswer.join("\n");
    case "controls":
      return m.terminalApproveControls();
    case "here":
      return m.terminalApproveHere();
    case "computer":
      return m.terminalApproveComputer({ computer: printable(answer.computer) });
    case "root":
      return m.terminalApproveRoot();
    case "unavailable":
      return m.terminalApproveUnavailable();
    case "unsupported":
      return m.terminalApproveUnsupported();
  }
}

/** Where a system keeps its own sudo; the search path, which this user writes, is not asked. */
const SUDO = ["/usr/bin/sudo", "/run/wrappers/bin/sudo", "/bin/sudo"];

async function ownSudo(): Promise<string | undefined> {
  for (const path of SUDO) if (await trustedProgram(path)) return path;
  return undefined;
}

export function runApprovePhone(words: readonly string[], dataDir: string): Promise<number> {
  return approvePhone(words, thisComputer(dataDir));
}

export function thisComputer(dataDir: string): ApprovePhoneDeps {
  const run: ApprovePhoneDeps["run"] = (program, args, shown) =>
    new Promise((done) => {
      const child = spawn(program, args, { env: hostEnv(), stdio: shown ? "inherit" : "ignore" });
      child.on("error", () => done(-1));
      child.on("exit", (code) => done(code ?? -1));
    });
  return {
    uid: process.getuid?.() ?? 0,
    platform: hostPlatform(),
    terminal: process.stdin.isTTY === true && process.stdout.isTTY === true,
    waiting: async () => {
      const asked = await askRunningApp(dataDir, APPROVE_COMMAND_PATH, approveCommandAnswerSchema);
      return "kind" in asked ? { state: asked.kind } : asked.answer;
    },
    confirm: async () => {
      const asked = await askRunningApp(dataDir, APPROVE_CONFIRM_PATH, approveConfirmAnswerSchema);
      return "answer" in asked && asked.answer.saved;
    },
    say: (line) => process.stdout.write(`${line}\n`),
    ask: async (question) => {
      const lines = createInterface({ input: process.stdin, output: process.stdout });
      try {
        return await Promise.race([
          lines.question(`${question} `),
          new Promise<string>((done) => lines.once("close", () => done(""))),
        ]);
      } finally {
        lines.close();
      }
    },
    sudo: ownSudo,
    run,
    now: Date.now,
    pause: () => new Promise((done) => setTimeout(done, 2_000)),
  };
}
