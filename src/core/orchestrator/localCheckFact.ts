import type { FactDotState } from "@shared/factDot";
import { type Said, type SaidSentence, said, saidMark } from "@shared/i18n/said";
import { localCheckReading } from "@shared/localChecks";
import type { TaskDelivery } from "../storage/taskRecords";

const LABEL = said("settleLocalChecksLabel");

/**
 * The local checks' state on a settle card's fact strip: the newest run at the
 * version on offer, in every delivery, a project that lives only on the
 * computer included (docs/project-files.md, "Local checks"). `offered` is the
 * head the card offers: a local-only offer carries it while its delivery
 * records none. Undefined when no version is on offer, or when the task ran
 * none and either the project lists none or the tool was never offered
 * (`runnable` false: `localChecksRunHere`), since "not run" would then
 * blame the crewmate for a tool it never had. `running` is the commit the
 * home's run of the task is at, which the card names while that run is at
 * the offered version, since its last result would no longer be the news.
 */
export function localChecksFact(
  listed: readonly string[] | undefined,
  delivery: Pick<TaskDelivery, "localChecks"> | null | undefined,
  offered: string | undefined,
  runnable: boolean,
  running?: string,
): { dot: FactDotState; label: Said; value: string; rest?: SaidSentence } | undefined {
  if (!offered) return undefined;
  const head = offered.slice(0, 7);
  if (running === offered)
    return {
      dot: "running",
      label: LABEL,
      value: saidMark(said("settleLocalChecksRunning", { head })),
    };
  if (!delivery?.localChecks?.length && !(runnable && listed?.length)) return undefined;
  const reading = localCheckReading(delivery?.localChecks, offered);
  if (reading.kind === "passed")
    return {
      dot: "ok",
      label: LABEL,
      value: saidMark(said("settleLocalChecksPassed", { count: reading.total })),
      rest: [said("settleLocalChecksAt", { head })],
    };
  if (reading.kind === "failed")
    return {
      dot: "failed",
      label: LABEL,
      value: saidMark(said("settleLocalChecksFailed", { command: reading.command })),
      rest: [
        said("settleLocalChecksStepAt", {
          step: String(reading.step),
          total: String(reading.total),
          head,
        }),
      ],
    };
  return { dot: "idle", label: LABEL, value: saidMark(said("settleLocalChecksNotRun")) };
}
