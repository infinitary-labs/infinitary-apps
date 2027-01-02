import { spawn } from "node:child_process";
import { access, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { appIdOf } from "@shared/codeNames";
import type { BuildFlavor } from "@shared/userDataFolders";
import { writePrivate } from "../../devices/identity";
import { powerShellWord } from "../../devices/powerShellWord";
import { type Launchctl, type Launcher, plistString } from "../../helper/serviceLifecycle";
import {
  copyForTerminals,
  isWindowsCopy,
  startOutsideTask,
  sweepTerminalCopies,
  type WindowsCopies,
} from "../../helper/windowsCopy";
import { hostEnv } from "../../hostEnv";
import type { HolderHost } from "./heldShells";
import { holderRecordPath } from "./holderLine";

/** The word that starts this app as a holder, before its records' folder and its id (src/main/index.ts). */
export const HOLD_TERMINALS = "hold-terminals";

export type HolderStart = {
  build: string;
  flavor: BuildFlavor;
  /** How a person's own start of this app begins. */
  launcher: Launcher;
  /** The environment of a holder started as a child; `hostEnv` when absent. */
  env?: () => NodeJS.ProcessEnv;
  /** What starts it outside the service; absent for a run a test isolated, whose holder is a plain child. */
  outside?:
    | { system: "mac"; launchctl: Launchctl; uid: number }
    | { system: "linux"; systemdRun: string }
    | { system: "windows"; copies: WindowsCopies; dataDir: string };
};

/**
 * Starts the terminals' holder where neither the service's end nor the
 * app's update reaches it, and where the account's sign-out does
 * (docs/terminals.md, "The holder"): a launchd job of the login session on a
 * Mac, a scope of this user's systemd on Linux, and on Windows a program
 * outside the service's task, from a copy the app's installer leaves alone.
 */
export function holderHost(how: HolderStart): HolderHost {
  const words = (folder: string, id: string) => [...how.launcher.args, HOLD_TERMINALS, folder, id];
  const child = (program: string, args: readonly string[]) => {
    const started = spawn(program, args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      cwd: homedir(),
      env: (how.env ?? hostEnv)(),
    });
    started.unref();
    return started;
  };
  const plain = (folder: string, id: string) =>
    new Promise<void>((resolve, reject) => {
      child(how.launcher.executable, words(folder, id))
        .once("spawn", resolve)
        .once("error", reject);
    });
  const { build, flavor, outside } = how;

  if (outside?.system === "mac") {
    const { launchctl, uid } = outside;
    const domain = `gui/${uid}`;
    const job = (id: string) => `${appIdOf(flavor)}.terminals.${id}`;
    const file = (folder: string, id: string) => join(folder, `${id}.plist`);
    return {
      build,
      start: async (folder, id) => {
        writePrivate(
          file(folder, id),
          jobPlist(job(id), [how.launcher.executable, ...words(folder, id)]),
        );
        // No session to start it in, as over SSH to a Mac nobody signed in to.
        if (!(await launchctl(["bootstrap", domain, file(folder, id)])).ok) {
          await rm(file(folder, id), { force: true });
          return plain(folder, id);
        }
        // A session may hold a start at load; one that runs already is left alone.
        await launchctl(["kickstart", `${domain}/${job(id)}`]);
      },
      forget: async (folder, id) => {
        if (!(await isThere(file(folder, id)))) return;
        await launchctl(["bootout", `${domain}/${job(id)}`]);
        await rm(file(folder, id), { force: true });
      },
    };
  }

  if (outside?.system === "linux")
    return {
      build,
      start: (folder, id) =>
        new Promise((resolve) => {
          const scope = ["--user", "--scope", "--quiet", "--collect", "--"];
          const fall = () => resolve(plain(folder, id));
          child(outside.systemdRun, [...scope, how.launcher.executable, ...words(folder, id)])
            .once("spawn", resolve)
            .once("error", fall)
            // A computer whose user has no systemd session: it ran nothing.
            .once("exit", async (code) => {
              if (code && !(await isThere(holderRecordPath(folder, id)))) fall();
            });
        }),
    };

  if (outside?.system === "windows") {
    const { copies, dataDir } = outside;
    return {
      build,
      start: async (folder, id) => {
        const { executable } = how.launcher;
        const program = isWindowsCopy(copies, flavor, dataDir, executable)
          ? executable
          : await copyForTerminals(copies, flavor, dataDir, executable, build);
        // i18n-exempt: a PowerShell line Windows runs, never shown to a person
        const script = `Start-Process -FilePath ${powerShellWord(program)} -ArgumentList ${powerShellWord(
          words(folder, id)
            .map((word) => `"${word}"`)
            .join(" "),
        )} -WorkingDirectory ${powerShellWord(homedir())} -WindowStyle Hidden`;
        if (!copies.powerShell || !(await startOutsideTask(copies.powerShell, script)))
          throw new Error("Windows did not start what holds the terminals.");
      },
      tidy: () => sweepTerminalCopies(copies, flavor, dataDir, build),
    };
  }

  return { build, start: plain };
}

const isThere = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

/** One start of `words` in the login session, which launchd never starts again and ends at sign-out. */
function jobPlist(label: string, words: readonly string[]): string {
  // i18n-exempt: a property list launchd reads, never shown to a person.
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "\t<key>Label</key>",
    `\t<string>${plistString(label)}</string>`,
    "\t<key>ProgramArguments</key>",
    "\t<array>",
    ...words.map((word) => `\t\t<string>${plistString(word)}</string>`),
    "\t</array>",
    "\t<key>RunAtLoad</key>",
    "\t<true/>",
    "\t<key>ProcessType</key>",
    "\t<string>Interactive</string>",
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}
