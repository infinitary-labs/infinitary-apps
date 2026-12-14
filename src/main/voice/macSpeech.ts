import { type ChildProcess, spawn } from "node:child_process";
import { hostEnv } from "@core/hostEnv";
import { hostPlatform } from "@core/platform";

export type SpeechResult = "finished" | "unavailable" | "failed" | "cancelled";

type SpeechCommand = { program: string; prefix: string[]; platform?: NodeJS.Platform };
type ChildResult = { ok: boolean; output: string };

export function speechDeadlineMs(characters: number): number {
  // Numeric and punctuation-heavy text can take much longer to speak than ordinary prose.
  return Math.max(300_000, 60_000 + characters * 1_000);
}

/** Local, cancellable speech; the text is never passed as a command argument. */
export class MacSpeech {
  private generation = 0;
  private child: ChildProcess | null = null;
  private running: Promise<ChildResult> | null = null;

  constructor(private readonly command: SpeechCommand = { program: "/usr/bin/say", prefix: [] }) {}

  async say(text: string): Promise<SpeechResult> {
    const generation = ++this.generation;
    const previous = this.running;
    this.child?.kill("SIGKILL");
    if (previous) await previous;
    if (generation !== this.generation) return "cancelled";
    if (
      (this.command.platform ?? hostPlatform()) !== "darwin" ||
      !text.trim() ||
      text.length > 16_000
    )
      return "unavailable";

    const voices = await this.run(["-v", "?"], undefined, 10_000);
    if (generation !== this.generation) return "cancelled";
    if (!voices.ok) return "failed";
    if (!/^Jamie \(Premium\)\s/mu.test(voices.output)) return "unavailable";

    // i18n-exempt: this is the exact macOS voice identifier, not displayed text.
    const spoken = await this.run(["-v", "Jamie (Premium)"], text, speechDeadlineMs(text.length));
    if (generation !== this.generation) return "cancelled";
    return spoken.ok ? "finished" : "failed";
  }

  stop(): void {
    this.generation += 1;
    this.child?.kill("SIGKILL");
  }

  private run(args: string[], text: string | undefined, timeout: number): Promise<ChildResult> {
    const run = new Promise<ChildResult>((resolve) => {
      let settled = false;
      let timedOut = false;
      let output = "";
      let child: ChildProcess;
      try {
        child = spawn(this.command.program, [...this.command.prefix, ...args], {
          env: hostEnv(),
          stdio: ["pipe", text === undefined ? "pipe" : "ignore", "ignore"],
        });
      } catch {
        resolve({ ok: false, output: "" });
        return;
      }
      this.child = child;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (this.child === child) this.child = null;
        resolve({ ok, output });
      };
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, timeout);
      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (chunk: string) => {
        output = (output + chunk).slice(0, 256_000);
      });
      child.once("error", () => finish(false));
      child.once("close", (code) => finish(!timedOut && code === 0));
      child.stdin?.on("error", () => {});
      child.stdin?.end(text);
    });
    this.running = run;
    void run.then(() => {
      if (this.running === run) this.running = null;
    });
    return run;
  }
}
