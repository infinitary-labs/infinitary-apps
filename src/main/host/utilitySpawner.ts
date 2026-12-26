import type { HostChildProcess, HostChildSpawner } from "@core/host";
import { utilityProcess } from "electron";
import { stopsWithoutWaiting } from "./stopWithoutWaiting";

/**
 * Starts one built entry as a utility process the core talks to by messages.
 * The packaged app's run-as-node fuse is off, so Node's own `fork` would
 * start the whole app. What it prints goes to the app's own log.
 */
export function createUtilitySpawner(entryPath: string, serviceName: string): HostChildSpawner {
  return {
    spawn: (): HostChildProcess => {
      const child = stopsWithoutWaiting(
        utilityProcess.fork(entryPath, [], { serviceName, stdio: "inherit" }),
      );
      let exited = false;
      const exitListeners: ((code: number | null) => void)[] = [];
      child.once("exit", (code) => {
        exited = true;
        for (const listener of exitListeners) listener(code);
      });
      return {
        get pid() {
          return child.pid;
        },
        postMessage: (message) => {
          if (!exited) child.postMessage(message);
        },
        onMessage: (listener) => child.on("message", listener),
        onExit: (listener) => {
          exitListeners.push(listener);
        },
        kill: () => {
          if (!exited) child.kill();
        },
      };
    },
  };
}
