import { spawn } from "node:child_process";
import { hostEnv } from "@core/hostEnv";
import { hostPlatform } from "@core/platform";

/** Only the system Terminal on macOS has an approved local launch path. */
export async function openTaskWorktreeTerminal(path: string): Promise<boolean> {
  if (hostPlatform() !== "darwin") return false;
  return new Promise((resolve) => {
    const child = spawn(
      "/usr/bin/open",
      ["-a", "/System/Applications/Utilities/Terminal.app", path],
      { env: hostEnv(), stdio: "ignore" },
    );
    child.once("error", () => resolve(false));
    child.once("exit", (code) => resolve(code === 0));
  });
}
