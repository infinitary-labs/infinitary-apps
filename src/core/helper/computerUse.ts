import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type ComputerUseOrderChannel, computerUseOrders } from "@shared/workComputerUse";
import { z } from "zod";
import { startComputerUse } from "../computerUse/computerUseHere";
import type { TaskComputer } from "../computerUse/owner";
import { type ComputerUsePermission, NOTHING_ALLOWED } from "../computerUse/permission";
import { writeKept } from "../computerUse/record";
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
 * The home's last word on its own `disableComputerUse`, kept for the grant
 * this computer joined with, so it holds while the home is out of reach and
 * after a restart; another home's word never counts.
 */
class HomeWord {
  /** Undefined until this home has said it once. */
  private held: boolean | undefined;
  private onDisk: boolean | undefined;
  /** The newest word heard, so an older one still being written never replaces it. */
  private newest: object | undefined;
  private writing: Promise<unknown> = Promise.resolve();

  private constructor(
    private readonly file: string,
    private readonly device: string,
  ) {}

  static async open(file: string, device: string): Promise<HomeWord> {
    const word = new HomeWord(file, device);
    try {
      const kept = homeWordSchema.parse(JSON.parse(await readFile(file, "utf8")));
      if (kept.device === device) word.held = word.onDisk = kept.disabled;
    } catch {
      // Nothing it can read: this home has said nothing yet.
    }
    return word;
  }

  get disabled(): boolean | undefined {
    return this.held;
  }

  /** Off holds at once; on only once it is on the disk. Throws when it is not, so the home says it again. */
  async hear(disabled: boolean): Promise<void> {
    const word = {};
    this.newest = word;
    if (disabled) this.held = true;
    const written = this.writing.then(async () => {
      if (this.onDisk === disabled) return;
      await writeKept(this.file, {
        version: 1,
        device: this.device,
        disabled,
      } satisfies z.infer<typeof homeWordSchema>);
      this.onDisk = disabled;
    });
    this.writing = written.catch(() => undefined);
    await written;
    if (this.newest === word) this.held = disabled;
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
  /** The work folder, whose `computer-use/` this keeps. */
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
  const dir = join(dataDir, "computer-use");
  const home = await HomeWord.open(join(dir, "home-policy.json"), homeDevice);
  const off = () =>
    policy.current().effective.disableComputerUse === true || home.disabled === true;
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of listeners) listener();
  };
  const unsubscribe = policy.subscribe(changed);
  const started = startComputerUse({
    dir,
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
          home.disabled === undefined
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
      const heard = home.hear(disabled);
      // Once as it lands, so what runs under a new policy ends at once, and once when it is kept.
      changed();
      await heard;
      changed();
      return { ok: true };
    },
    close: async () => {
      unsubscribe();
      await started?.close();
    },
  };
}
