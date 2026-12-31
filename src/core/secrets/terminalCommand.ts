import { realpath } from "node:fs/promises";
import { appLauncher } from "../helper/launcher";
import type { HostCapabilities } from "../host";
import { hostEnv } from "../hostEnv";
import { hostPlatform } from "../platform";
import { shellWord } from "../update/linuxInstall";
import { findOnPathLater } from "../userBin";

/** The app's command that confirms a waiting phone (docs/secrets.md, "Confirming a phone in the terminal"). */
export const APPROVE_PHONE = "approve-phone";

/**
 * The line a person types in this computer's terminal, as short as it works
 * here: the package's own command where the search path leads to this app,
 * else this app's whole path.
 */
export async function terminalCommand(app: HostCapabilities["app"]): Promise<string> {
  const { executable, args } = appLauncher({
    packaged: app.packaged,
    platform: hostPlatform(),
    execPath: process.execPath,
    appDir: app.appDir,
    resourcesDir: app.resourcesDir,
    env: process.env,
  });
  const named = args.length === 0 && (await findOnPathLater("infinitary", hostEnv()));
  const program =
    named && (await sameFile(named, executable)) ? ["infinitary"] : [executable, ...args];
  return [...program, APPROVE_PHONE].map(shellWord).join(" ");
}

async function sameFile(one: string, other: string): Promise<boolean> {
  try {
    return (await realpath(one)) === (await realpath(other));
  } catch {
    return false;
  }
}
