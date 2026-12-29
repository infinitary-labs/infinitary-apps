import { execFile, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { promisify } from "node:util";

const LSAPPINFO = "/usr/bin/lsappinfo";

/** macOS's own number for a running app, as `lsappinfo` prints it. */
const APP_NUMBER = /ASN:0x[0-9a-f]+-0x[0-9a-f]+/;

/** The app one line of `lsappinfo listen` is about, or undefined for any other line. */
export function activatedApp(line: string): string | undefined {
  const affected = line.split("affectedASN=")[1];
  return affected && APP_NUMBER.exec(affected)?.[0];
}

/**
 * Hear each time macOS makes one app the active one, until the answer is
 * called. macOS tells a program of another app's activation only through
 * AppKit, which Node does not reach, or this tool of its own; a poll would
 * miss an app that was active for an instant.
 */
export function onAppActivated(
  pid: number,
  heard: () => void,
  options: { env: NodeJS.ProcessEnv; log: (line: string) => void },
): () => void {
  const { env, log } = options;
  const failed = (error: unknown): void => {
    // i18n-exempt: a line in the app's log, which no window shows
    log(`[task-browser] could not watch for Dock clicks: ${String(error)}`);
  };
  let stopped = false;
  const child = spawn(LSAPPINFO, ["listen", "+becameFrontmost", "forever"], {
    env,
    stdio: ["ignore", "pipe", "ignore"],
  });
  child.once("error", failed);
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    const active = activatedApp(line);
    if (!active) return;
    promisify(execFile)(LSAPPINFO, ["find", `pid=${pid}`], { env, timeout: 5_000 }).then(
      ({ stdout }) => {
        if (!stopped && APP_NUMBER.exec(stdout)?.[0] === active) heard();
      },
      failed,
    );
  });
  return () => {
    stopped = true;
    lines.close();
    child.kill();
  };
}
