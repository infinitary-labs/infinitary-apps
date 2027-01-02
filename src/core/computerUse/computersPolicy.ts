import { COMPUTER_USE_ELSEWHERE_CHANGE, computerUseOrders } from "@shared/workComputerUse";
import { background } from "../background";
import { contractChange, listsChange } from "../connection/contractChanges";
import type { WorkDevices } from "../placed/workDevices";

/** A computer that ends computer use for a task at its home's word (`computer-use-elsewhere.md`). */
export const COMPUTER_USE_ELSEWHERE = contractChange(COMPUTER_USE_ELSEWHERE_CHANGE);

const POLICY = "inf:computer-use:policy";

/**
 * Says the home's own `disableComputerUse` to every computer that runs its
 * work (docs/computer-use.md, "On a computer that runs work"): each time one
 * comes into reach and on each change, and again after a failure while it
 * stays in reach. One order at a time goes to each, and it carries the
 * policy as it stands when it goes. An older computer is sent nothing.
 */
export function sayComputerUsePolicy({
  devices,
  off,
  onPolicy,
  retryMs = 1_000,
}: {
  devices: Pick<WorkDevices, "ask" | "onWorkDevice" | "version">;
  /** Whether the home's organization turned computer use off now. */
  off: () => boolean;
  onPolicy: (listener: () => void) => unknown;
  retryMs?: number;
}): void {
  type Contact = { said?: boolean; saying: boolean; failed: boolean };
  const contacts = new Map<string, Contact>();

  const say = async (deviceId: string, contact: Contact): Promise<void> => {
    // The one under way reads the policy again before it ends.
    if (contact.saying) return;
    contact.saying = true;
    while (contacts.get(deviceId) === contact && contact.said !== off()) {
      const disabled = off();
      try {
        const answer = await devices.ask(deviceId, POLICY, [{ disabled }]);
        computerUseOrders[POLICY].response.parse(answer);
        contact.said = disabled;
      } catch (error) {
        if (!contact.failed)
          // i18n-exempt: a line in the app's log
          console.warn(`[computer-use] the policy is said again to ${deviceId}: ${String(error)}`);
        contact.failed = true;
        await new Promise((done) => {
          setTimeout(done, retryMs).unref?.();
        });
      }
    }
    contact.saying = false;
  };

  devices.onWorkDevice(({ deviceId, contact }) => {
    contacts.delete(deviceId);
    if (contact !== "in-reach") return;
    if (!listsChange(devices.version(deviceId)?.changes, COMPUTER_USE_ELSEWHERE)) return;
    const reached = { saying: false, failed: false };
    contacts.set(deviceId, reached);
    background.start("say-computer-use-policy", say(deviceId, reached));
  });
  onPolicy(() => {
    for (const [deviceId, contact] of contacts)
      background.start("say-computer-use-policy", say(deviceId, contact));
  });
}
