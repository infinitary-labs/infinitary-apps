import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { writePrivate } from "@core/devices/identity";
import { hostPlatform } from "@core/platform";

/** This computer alone keeps its spoken-reply switch. */
export class SpokenReplySettings {
  private enabled: boolean;
  private readonly listeners = new Set<(enabled: boolean) => void>();

  constructor(
    private readonly path: string,
    private readonly platform: () => NodeJS.Platform = hostPlatform,
  ) {
    try {
      const value: unknown = JSON.parse(readFileSync(path, "utf8"));
      this.enabled =
        typeof value === "object" && value !== null && "enabled" in value && value.enabled === true;
    } catch {
      this.enabled = false;
    }
  }

  get(): boolean {
    return this.platform() === "darwin" && this.enabled;
  }

  set(enabled: boolean): boolean {
    if (this.platform() !== "darwin")
      throw new Error("Spoken replies are not available on this computer.");
    if (!enabled) {
      this.enabled = false;
      this.publish();
    }
    mkdirSync(dirname(this.path), { recursive: true });
    writePrivate(this.path, JSON.stringify({ enabled }));
    if (enabled) {
      this.enabled = true;
      this.publish();
    }
    return this.enabled;
  }

  subscribe(listener: (enabled: boolean) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private publish(): void {
    for (const listener of this.listeners) listener(this.enabled);
  }
}
