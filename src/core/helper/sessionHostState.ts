import type { CrewApproval } from "@shared/approvalMode";
import type { HookRun } from "@shared/hooks";
import type { PlacedSpec } from "@shared/work";
import type { OpenReads } from "../session/openReads";
import type { PersonalVersion } from "../session/personalSet";
import type {
  ModelSession,
  SessionBackend,
  SessionCompaction,
  SessionRenewal,
} from "../session/session";
import type { OutboxTask } from "./sessionHostOutbox";

export type Held = OutboxTask & {
  session: ModelSession | null;
  /** Reopening the home’s side can enable the policy without interrupting this conversation. */
  speed: boolean;
  /**
   * The home's summary rule: its open's, then the newest a prompt carried,
   * read at each prompt so a changed Settings choice applies at the next
   * message (`summary-point.md`); unset keeps the app's own rule.
   */
  compaction?: SessionCompaction | undefined;
  /** The crew's approval mode and review rules the home sent with the open (`crew-approval.md`). */
  approval?: CrewApproval | undefined;
  /** The task's turned-on hooks: its open's, then the newest a prompt carried (`personal-hooks.md`). */
  hooks?: HookRun[] | undefined;
  backend: SessionBackend | null;
  /** The version of the home's personal set the open conversation read, when it read one. */
  personal?: PersonalVersion | undefined;
  /** Lets the version folder the open conversation reads go once it ends (`PersonalCopy.forHome`). */
  releasePersonal?: (() => void) | undefined;
  /** The last Pi shell count sent, so another task's job does not repeat it. */
  jobs: number | undefined;
  /** The job that count last named, so a change of its longest-running job is sent too. */
  jobId: string | undefined;
  /** The app's own reads the open conversation has open, which the home's quiet check may answer (INF-2603). */
  readonly openReads: OpenReads;
  /**
   * Aborted by the home's stop order (`inf:session:abort`), then replaced: it
   * ends every request of this task's tool callbacks and commands still
   * waiting on the home, so an answer that never comes cannot hold an
   * interrupt (INF-7527).
   */
  waits: AbortController;
  /** The account of this computer's own the open conversation is bound to, if it is one. */
  account: string | undefined;
  project?: string | null; // Its newest open's, kept on a reattach (`heldAccountLeavesOut`).
  /** The session the open conversation started over from, until a turn of it finishes (`PlacedState.renewal`). */
  renewal: SessionRenewal | undefined;
  /** The renewal a conversation let go of for the home to open again carries into that open (`holdReopen`). */
  heldRenewal?: SessionRenewal;
  opening: Promise<void> | null;
  unsubscribe: (() => Promise<void>) | null;
  readonly orders: Map<string, unknown>;
  /** Orders run one at a time per task. */
  chain: Promise<unknown>;
  /** Settles once the prompt's turn running here has ended and its end is written. */
  turnOver: Promise<void> | undefined;
  settledPrompt?: { orderId: string; unread: boolean };
  /** The working copy's orders being done now, by id: one asked again waits for the same. */
  copying: Map<string, Promise<unknown>>;
  /** The tool names, instructions and commands this conversation was opened with. */
  opened:
    | {
        tools: readonly string[];
        instructions: string;
        sourceContext: string;
        browser: boolean;
        integrations: boolean;
        load: boolean;
        stops: boolean;
        files: boolean;
        secrets: boolean;
      }
    | undefined;
  /** What the home opened the open conversation with, so a pass that rewrites its files opens it again. */
  spec: PlacedSpec | undefined;
};
