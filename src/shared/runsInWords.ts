import * as m from "./i18n/messages.generated";
import { type SaidPart, saidPart } from "./i18n/said";
import {
  CLOUD,
  environmentKindSchema,
  isGuest,
  isWindowsRuntime,
  RUNTIME_NAMES,
  type RuntimeFact,
} from "./runsIn";

/**
 * A project's Runs in, as its row and its change card name it. A saved name
 * this build does not know is shown as it stands, since the start that reads
 * it refuses and the person has to find what to change.
 */
export function runsInLabel(value: string | null | undefined): string {
  if (value == null) return m.settingsProjectsRunsInWorkingCopy();
  const known = environmentKindSchema.safeParse(value);
  if (!known.success) return value;
  return known.data === CLOUD ? m.settingsProjectsRunsInCloud() : RUNTIME_NAMES[known.data];
}

/** Why an app holds no task on the computer that said this, in a few words; nothing where it is ready. */
export function containerAppMark({ runtime, state }: RuntimeFact): string {
  switch (state) {
    case "ready":
      return "";
    case "missing":
      return m.settingsProjectsRunsInMissing();
    case "stopped":
      return isWindowsRuntime(runtime)
        ? m.settingsProjectsRunsInNoAnswer()
        : m.settingsProjectsRunsInStopped();
    case "needs-access":
      return m.settingsProjectsRunsInNeedsAccess();
    case "needs-kvm":
      return m.settingsProjectsRunsInNeedsKvm();
    case "needs-qemu":
      return m.settingsProjectsRunsInNeedsQemu();
    case "needs-git":
      return m.settingsProjectsRunsInNeedsGit();
    case "unsupported":
      if (runtime === "lima") return m.settingsProjectsRunsInNeedsLinux();
      if (isWindowsRuntime(runtime)) return m.settingsProjectsRunsInOnlyWindows();
      return isGuest(runtime)
        ? m.settingsProjectsRunsInNeedsMac()
        : m.settingsProjectsRunsInUnsupported();
  }
}

/**
 * What Lima's machines still need on a computer and how a person gives it, for
 * a start's refusal and for Settings; nothing where they need nothing, or where
 * every app says it alike. Each language's sentence ends with the command, so
 * that Settings can draw that apart, and `there` names another computer.
 */
export function limaNeeds(
  { runtime, state, command = "" }: RuntimeFact,
  there: string | null,
): SaidPart | undefined {
  if (runtime !== "lima") return undefined;
  const computer = there ?? "";
  const here = there === null;
  switch (state) {
    case "ready":
    case "stopped":
      return undefined;
    case "missing":
      return here
        ? saidPart("crewmateLimaMissingHere", { command })
        : saidPart("crewmateLimaMissing", { computer, command });
    case "needs-kvm":
      return here
        ? saidPart("crewmateLimaNeedsKvmHere")
        : saidPart("crewmateLimaNeedsKvm", { computer });
    case "needs-access":
      return here
        ? saidPart("crewmateLimaNeedsAccessHere", { command })
        : saidPart("crewmateLimaNeedsAccess", { computer, command });
    case "needs-qemu":
      return here
        ? saidPart("crewmateLimaNeedsQemuHere", { command })
        : saidPart("crewmateLimaNeedsQemu", { computer, command });
    case "unsupported":
      return here
        ? saidPart("crewmateLimaUnsupportedHere")
        : saidPart("crewmateLimaUnsupported", { computer });
  }
}
