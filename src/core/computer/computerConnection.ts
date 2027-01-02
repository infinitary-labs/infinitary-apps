import { computerAllowCardId } from "../orchestrator/hostCards";
import type { AppPaths } from "../paths";
import { computerAllowsFor } from "./allows";
import { MacComputerDriver } from "./driver";
import type { ComputerConnection } from "./types";

/**
 * The gate every computer command passes (`infinitary-computer-axi`): one
 * allow per app for that task, even under Full access, and the host raises
 * the card that asks for it. There is no connection without one.
 */
export type ComputerAllowGate = {
  taskId: string;
  paths: Pick<AppPaths, "crewmatesDir">;
  /** Put the allow card up; the captain's yes is what allows the app. */
  ask: (taskId: string, app: string) => void;
  /** Whether that card is already up for this task and app. */
  asking: (cardId: string) => boolean;
};

/**
 * The apps this command never drives (docs/axi-commands.md, "The computer
 * command"): Infinitary's own windows, the terminals a crewmate could run a
 * command in, the operating system's permission windows and the login
 * screen, and the shortcuts that quit, lock or log out. Nothing is sent to
 * any of them.
 */
// i18n-exempt: these are the names macOS gives its own processes, compared against an app's name, never shown to a person
const REFUSED_APPS = new Set([
  "Infinitary",
  "com.infinitary.app",
  "Terminal",
  "iTerm",
  "iTerm2",
  "Warp",
  "Alacritty",
  "kitty",
  "WezTerm",
  "System Settings",
  "System Preferences",
  "SecurityAgent",
  "CoreServicesUIAgent",
  "UserNotificationCenter",
  "loginwindow",
  "SystemUIServer",
]);

/** A website is the task browser's, never this command's. */
// i18n-exempt: these are the names macOS gives a browser's process, compared against an app's name, never shown to a person
const BROWSER_APPS = new Set([
  "Safari",
  "Safari Technology Preview",
  "Google Chrome",
  "Chrome",
  "Canary",
  "Firefox",
  "Firefox Developer Edition",
  "Arc",
  "Brave Browser",
  "Microsoft Edge",
  "Opera",
  "Vivaldi",
  "Chromium",
]);

export class MacComputerConnection implements ComputerConnection {
  private driver = new MacComputerDriver();

  constructor(private readonly gate: ComputerAllowGate) {}

  /** Why this app is refused before any allow, or how its allow stands. */
  private refusal(app: string): { text: string; refused: string } | undefined {
    if (REFUSED_APPS.has(app))
      return {
        // i18n-exempt: served to a crewmate in English
        text: `${app} is refused: it is Infinitary's own window, a terminal, a permission window, the login screen, or a way out of the session. Nothing was sent.`,
        refused: "refused",
      };
    if (BROWSER_APPS.has(app))
      return {
        // i18n-exempt: served to a crewmate in English
        text: `A website is refused here: run \`infinitary-browser-axi\` for a page. Nothing was sent.`,
        refused: "website",
      };
    return undefined;
  }

  /** Whether this task may drive that app now; asks on a card when it may not. */
  private allowed(app: string): boolean {
    const gate = this.gate;
    if (computerAllowsFor(gate.paths).granted(gate.taskId, app)) return true;
    if (!gate.asking(computerAllowCardId(gate.taskId, app))) gate.ask(gate.taskId, app);
    return false;
  }

  async call(_command: string, op: string, input: Record<string, unknown>) {
    const app = String(input.app ?? "");
    const refused = this.refusal(app);
    if (refused) return { kind: "answer" as const, answer: refused };
    if (!this.allowed(app)) {
      return {
        kind: "answer" as const,
        answer: {
          // i18n-exempt: served to a crewmate in English
          text: `\`${app}\` is not allowed for this task yet. A card asking you to allow ${app} is how it passes; until then nothing is sent.`,
          refused: "allow",
        },
      };
    }
    if (op === "computer.list") {
      const r = await this.driver.list(app);
      return {
        kind: "answer" as const,
        answer: { text: JSON.stringify(r), data: r as Record<string, unknown> },
      };
    }
    if (op === "computer.click") {
      const ref = String(input.ref ?? "");
      const r = await this.driver.click(app, ref);
      return {
        kind: "answer" as const,
        answer: {
          text: JSON.stringify(r),
          data: r as Record<string, unknown>,
          refused: r.ok ? undefined : "refused",
        },
      };
    }
    if (op === "computer.set-value") {
      const ref = String(input.ref ?? "");
      const value = String(input.value ?? "");
      const r = await this.driver.setValue(app, ref, value);
      return {
        kind: "answer" as const,
        answer: {
          text: JSON.stringify(r),
          data: r as Record<string, unknown>,
          refused: r.ok ? undefined : "refused",
        },
      };
    }
    return {
      kind: "answer" as const,
      // i18n-exempt: served to a crewmate in English
      answer: { text: "That is not a computer operation.", refused: "invalid" },
    };
  }
}
