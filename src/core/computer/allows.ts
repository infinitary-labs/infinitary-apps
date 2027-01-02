import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AppPaths } from "../paths";

/**
 * One allow per app for `infinitary-computer-axi`, even under Full access
 * (docs/axi-commands.md, "The computer command"): a task drives an app only
 * after the captain allowed that app for it, and the host raises the card
 * that asks. Nothing else is decided here.
 */
export class ComputerAllows {
  private readonly kept = new Map<string, Set<string>>();

  constructor(private readonly file: (taskId: string) => string) {}

  private apps(taskId: string): Set<string> {
    let set = this.kept.get(taskId);
    if (!set) {
      set = new Set();
      const path = this.file(taskId);
      try {
        if (existsSync(path)) {
          const read = JSON.parse(readFileSync(path, "utf8")) as { apps?: unknown };
          if (Array.isArray(read.apps))
            for (const app of read.apps) if (typeof app === "string") set.add(app);
        }
      } catch {
        // A record it cannot read allows nothing, so the card asks again.
      }
      this.kept.set(taskId, set);
    }
    return set;
  }

  granted(taskId: string, app: string): boolean {
    return this.apps(taskId).has(app);
  }

  allow(taskId: string, app: string): void {
    const set = this.apps(taskId);
    if (set.has(app)) return;
    set.add(app);
    const path = this.file(taskId);
    try {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `${JSON.stringify({ version: 1, apps: [...set] }, null, 2)}\n`);
    } catch {
      // Kept for this run even when it cannot be saved; the card asks again next time.
    }
  }

  forget(taskId: string): void {
    this.kept.delete(taskId);
  }
}

/** One allow store per folder of tasks, so every owner reads the same answers. */
const stores = new Map<string, ComputerAllows>();

export function computerAllowsFor(paths: Pick<AppPaths, "crewmatesDir">): ComputerAllows {
  const key = paths.crewmatesDir;
  let store = stores.get(key);
  if (!store) {
    store = new ComputerAllows((taskId) => join(key, taskId, "allowed-apps.json"));
    stores.set(key, store);
  }
  return store;
}
