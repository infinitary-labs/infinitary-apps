import type { saidLine } from "@shared/i18n/said";
import type { PrivacyWait } from "@shared/load";
import { macosAnswerLine, macosAsksLine } from "@shared/macosQuestionWords";
import type { ComputerResourcesView } from "@shared/resources";

const WAITING_PREFIX = "macos-wait:";
const CLOSED_PREFIX = "macos-wait-closed:";
const GENERAL_PREFIX = "macos-wait-general:";

type Line = ReturnType<typeof saidLine>;
/** A waiting line on a task with no closing line yet. */
type Told = { id: string; taskId: string; computer: string };

/**
 * Says on a task that macOS holds its program, and how that ended
 * (docs/macos-privacy.md, "The task's lines"), for the home and every Mac
 * that runs work. A task has one waiting line at a time, which stands as its
 * Now, and each gets one closing line: macOS's answer, the program's end, or
 * that the answer can no longer be heard. Its once-names are kept in the
 * inbox, so a restart of the home neither repeats a line nor leaves one open.
 */
export class PrivacyWaitNotices {
  /** By task. */
  private readonly told = new Map<string, Told>();
  private readonly general = new Set<string>();

  constructor(
    private readonly options: {
      open: (taskId: string) => boolean;
      heard: (prefix: string) => readonly string[];
      recordOnce: (once: string) => boolean;
      /** Writes what it is given in one transaction. */
      together: (write: () => void) => void;
      progress: (taskId: string, line: Line, wait: Pick<PrivacyWait, "state" | "question">) => void;
      activity: (line: Line) => void;
    },
  ) {
    const closed = new Set(
      options.heard(CLOSED_PREFIX).map((name) => name.slice(CLOSED_PREFIX.length)),
    );
    for (const name of options.heard(WAITING_PREFIX)) {
      const key = name.slice(WAITING_PREFIX.length);
      const [id, taskId, ...computer] = key.split(":");
      if (!closed.has(key) && id && taskId)
        this.told.set(taskId, { id, taskId, computer: computer.join(":") });
    }
  }

  observe(view: ComputerResourcesView): void {
    if (view.computers.length === 0) return;
    const rows = view.computers.map((row) => ({ ...row, computer: row.computerId ?? "home" }));
    for (const told of [...this.told.values()]) {
      const row = rows.find(({ computer }) => computer === told.computer);
      const wait = row?.load?.privacyWaits?.find(({ id }) => id === told.id);
      // Out of reach, or not read yet since the home started: its question may still stand.
      if (wait ? wait.state === "waiting" : row && row.load?.status !== "fresh") continue;
      this.close(told, row?.label ?? "", wait);
    }
    for (const { computer, label, load } of rows) {
      if (load?.status !== "fresh") continue;
      for (const wait of load.privacyWaits ?? []) {
        if (wait.state !== "waiting") continue;
        const { id, taskId } = wait;
        if (taskId === undefined || !this.options.open(taskId)) this.say(computer, label, wait);
        else if (!this.told.has(taskId)) this.begin({ id, taskId, computer }, label, wait);
      }
    }
  }

  private begin(told: Told, label: string, wait: PrivacyWait): void {
    this.told.set(told.taskId, told);
    this.options.together(() => {
      if (this.options.recordOnce(WAITING_PREFIX + keyOf(told)))
        this.options.progress(told.taskId, macosAsksLine(label, wait), wait);
    });
  }

  private close(told: Told, label: string, wait: PrivacyWait | undefined): void {
    this.told.delete(told.taskId);
    this.options.together(() => {
      if (!this.options.recordOnce(CLOSED_PREFIX + keyOf(told)) || !this.options.open(told.taskId))
        return;
      this.options.progress(told.taskId, macosAnswerLine(label, wait), {
        state: wait?.state ?? "unheard",
        question: wait?.question ?? "any",
      });
    });
  }

  private say(computer: string, label: string, wait: PrivacyWait): void {
    const once = `${GENERAL_PREFIX}${computer}:${wait.id}`;
    if (this.general.has(once)) return;
    this.general.add(once);
    if (this.options.recordOnce(once)) this.options.activity(macosAsksLine(label, wait));
  }
}

/** The computer comes last, since its id is the one part another device chose. */
function keyOf({ id, taskId, computer }: Told): string {
  return `${id}:${taskId}:${computer}`;
}
