import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { APPROVING_PHONES_FILE, approvingPhonesFileSchema } from "./pairingRecords";

/**
 * Which phones' last hello listed `phone-secret-approvals`, kept in
 * `secret-approvals.json` beside the device list (docs/devices.md, "The saved
 * list"). Each hello replaces what was kept, so a phone whose app stops
 * listing the change stops being offered the Approves secret uses switch.
 * `DevicePairing` builds it and is still the one writer of the devices
 * folder: it hands its own write in.
 */
export class PairingApprovingPhones {
  private ids = new Set<string>();
  /** That could not be read this run: it is never written over, and no phone reads as approving. */
  private unreadable = false;

  constructor(
    private readonly dir: string,
    private readonly writeFile: (file: string, value: unknown) => void,
    private readonly onProblem: (text: string) => void,
  ) {}

  load(): void {
    try {
      const path = join(this.dir, APPROVING_PHONES_FILE);
      if (existsSync(path))
        this.ids = new Set(
          approvingPhonesFileSchema.parse(JSON.parse(readFileSync(path, "utf8"))).devices,
        );
    } catch {
      this.unreadable = true;
      // i18n-exempt: a log line, never shown
      this.onProblem("Which phones can approve secret uses cannot be read; none reads as one.");
    }
  }

  has(deviceId: string): boolean {
    return this.ids.has(deviceId);
  }

  /** Keeps what a phone's last hello said; true when that changed what is kept. */
  keep(deviceId: string, lists: boolean): boolean {
    if (this.unreadable || this.ids.has(deviceId) === lists) return false;
    if (lists) this.ids.add(deviceId);
    else this.ids.delete(deviceId);
    this.save();
    return true;
  }

  forget(deviceId: string): void {
    if (this.ids.delete(deviceId) && !this.unreadable) this.save();
  }

  private save(): void {
    try {
      this.writeFile(APPROVING_PHONES_FILE, { version: 1, devices: [...this.ids] });
    } catch (error) {
      // i18n-exempt: a log line, never shown
      this.onProblem(`could not keep which phones approve: ${(error as Error).message}`);
    }
  }
}
