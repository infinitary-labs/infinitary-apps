import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type ComputerUseOrderChannel, computerUseOrders } from "@shared/workComputerUse";
import { z } from "zod";
import { startComputerUse } from "../computerUse/computerUseHere";
import type { TaskComputer } from "../computerUse/owner";
import { type ComputerUsePermission, NOTHING_ALLOWED } from "../computerUse/permission";
import { writePrivate } from "../devices/identity";
import type { ManagedPolicyOwner } from "../policy/managedPolicy";
import { taskCloneAt } from "../workspace/taskCloneFile";
import type { PlacedTasks } from "./placedTasks";

/**
 * Computer use on a computer that runs its home's work (docs/computer-use.md,
 * "On a computer that runs work"): the same owner the home starts, under this
 * computer's own permission and policy, with each picture in the task's
 * evidence folder here. The home adds two things: its own organization's
 * policy, which holds here beside this computer's, and a stop.
 */
export type WorkComputerUse = {
  /** The task's command here, or nothing while nobody allowed it. */
  forTask(task: string): TaskComputer | undefined;
  /** Whether the organization turned it off, here or at the home. */
  off(): boolean;
  /** Ends it for the task at once; answers whether the task was using an app. */
  stop(task: string): Promise<boolean>;
  /** Answers one of the home's orders about it (`computerUseOrders`), or throws why not. */
  answer(channel: ComputerUseOrderChannel, args: unknown): Promise<unknown>;
  close(): Promise<void>;
};

// i18n-exempt: read by a crewmate's command, in English
const HOME_NOT_HEARD =
  "The first mate's computer has not said yet whether its organization allows computer use, so nothing was done. Run the command again once this computer reaches it.";

const homeWordSchema = z.object({
  version: z.literal(1),
  device: z.string(),
  disabled: z.boolean(),
});

/**
 * The home's last word on its own `disableComputerUse`, kept under the grant
 * this computer joined with: undefined until this home has said it once, for
 * another home's word never counts.
 */
async function keptWord(file: string, device: string): Promise<boolean | undefined> {
  try {
    const kept = homeWordSchema.parse(JSON.parse(await readFile(file, "utf8")));
    return kept.device === device ? kept.disabled : undefined;
  } catch {
    return undefined;
  }
}

export async function startWorkComputerUse({
  dataDir,
  homeDevice,
  tasks,
  policy,
  permission = NOTHING_ALLOWED,
  tool,
}: {
  /** The work folder, where this keeps `computer-use/` and the home's last word. */
  dataDir: string;
  /** The grant's device id this computer joined its home with. */
  homeDevice: string;
  tasks: Pick<PlacedTasks, "folders" | "open">;
  policy: Pick<ManagedPolicyOwner, "current" | "subscribe">;
  /** What the person allowed on this computer. */
  permission?: ComputerUsePermission;
  /** The tool and the apps a test stands in. */
  tool?: Parameters<typeof startComputerUse>[0]["tool"];
}): Promise<WorkComputerUse> {
  const wordFile = join(dataDir, "home-computer-use.json");
  let homeOff = await keptWord(wordFile, homeDevice);
  /** Off holds at once, on only once it is saved; throws when it is not, so the home says it again. */
  const hear = (disabled: boolean) => {
    if (disabled) homeOff = true;
    const word: z.infer<typeof homeWordSchema> = { version: 1, device: homeDevice, disabled };
    writePrivate(wordFile, JSON.stringify(word));
    homeOff = disabled;
  };
  const off = () => policy.current().effective.disableComputerUse === true || homeOff === true;
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of listeners) listener();
  };
  const unsubscribe = policy.subscribe(changed);
  const started = startComputerUse({
    dir: join(dataDir, "computer-use"),
    policyOff: off,
    onPolicy: (listener) => listeners.add(listener),
    permission,
    open: (task) => tasks.open().includes(task),
    sandboxed: (task) => taskCloneAt(tasks.folders(task).work) !== null,
    pictures: (task) => tasks.folders(task).evidence,
    ...(tool ? { tool } : {}),
  });
  const stop = async (task: string) => (await started?.owner.stop(task)) ?? false;
  return {
    forTask: (task) => {
      const computer = started?.owner.forTask(task);
      if (!computer) return undefined;
      return {
        // Until this home has said its policy once, no command here reaches the owner.
        run: async (op, input) =>
          homeOff === undefined
            ? { text: HOME_NOT_HEARD, refused: "refused" }
            : computer.run(op, input),
      };
    },
    off,
    stop,
    answer: async (channel, args) => {
      if (channel === "inf:computer-use:stop") {
        const [{ task }] = computerUseOrders[channel].request.parse(args);
        return { stopped: await stop(task) };
      }
      const [{ disabled }] = computerUseOrders[channel].request.parse(args);
      // Where no tool is supported there is nothing the policy could end.
      if (!started) return { ok: true };
      try {
        hear(disabled);
      } finally {
        changed();
      }
      return { ok: true };
    },
    close: async () => {
      unsubscribe();
      await started?.close();
    },
  };
}
