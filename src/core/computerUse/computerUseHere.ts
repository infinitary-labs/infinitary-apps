import { join } from "node:path";
import type { TaskStatus } from "@shared/tasks";
import { hostPlatform } from "../platform";
import { CuaDriver } from "./cuaDriver";
import { readMacApps } from "./macApps";
import { ComputerUse, type ComputerUseOptions } from "./owner";

/** How often the watch looks (docs/computer-use.md, "The watch"). */
const TEND_MS = 5_000;

/**
 * Whether a task of the home may hold an app on the home's own screen: one
 * that is not closed and runs there. One that runs on another computer uses
 * that computer's apps, under its rules.
 */
export function openAtTheHome(
  task: { status: TaskStatus; deviceId?: string | null } | null | undefined,
): boolean {
  return Boolean(task && !task.deviceId && task.status !== "done" && task.status !== "dropped");
}

/**
 * This computer's one owner of computer use, with its watch running; none
 * where no tool is supported yet. Ending it stops every tool it started.
 * The home and a computer that runs work both start theirs here.
 */
export function startComputerUse(
  options: Pick<
    ComputerUseOptions,
    "policyOff" | "permission" | "open" | "sandboxed" | "pictures"
  > & {
    /** Infinitary's folder for computer use on this computer. */
    dir: string;
    /** Hears each change of a policy that holds on this computer. */
    onPolicy: (listener: () => void) => unknown;
    /** The tool and the apps a test stands in; this Mac's own otherwise. */
    tool?: Pick<ComputerUseOptions, "adapter" | "apps">;
  },
): { owner: ComputerUse; close: () => Promise<void> } | undefined {
  if (!options.tool && hostPlatform() !== "darwin") return undefined;
  const tool = options.tool ?? {
    adapter: new CuaDriver(join(options.dir, "cua-driver")),
    apps: readMacApps,
  };
  const owner = new ComputerUse({
    ...options,
    ...tool,
    recordFile: join(options.dir, "record.json"),
    ownPids: [process.pid, process.ppid],
  });
  const tend = () =>
    void owner.tend().catch((error: unknown) => {
      // i18n-exempt: a line in the app's log
      console.warn(`[computer-use] the watch failed and looks again: ${String(error)}`);
    });
  tend();
  options.onPolicy(tend);
  const timer = setInterval(tend, TEND_MS);
  timer.unref?.();
  return {
    owner,
    close: () => {
      clearInterval(timer);
      return owner.shutdown();
    },
  };
}
