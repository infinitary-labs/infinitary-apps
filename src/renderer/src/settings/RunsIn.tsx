import { FACT_GAP } from "@shared/factGap";
import * as m from "@shared/i18n/messages.generated";
import { wordSaid } from "@shared/i18n/said";
import { AUTOMATIC_COMPUTER } from "@shared/placement";
import { type RepoView, runsHereOnly } from "@shared/repos";
import {
  CLOUD,
  CONTAINER_RUNTIMES,
  type ContainerRuntime,
  isGuest,
  isWindowsRuntime,
  type RunsIn,
  type RuntimeFact,
  runsInSchema,
  WINDOWS_RUNTIMES,
} from "@shared/runsIn";
import { containerAppMark, limaNeeds, runsInLabel } from "@shared/runsInWords";
import type { DeviceSignIns } from "@shared/signIns";
import { useEffect, useState } from "react";
import { CopyLine } from "../devices/JoinAnotherMac";
import { PolicyRow } from "./PolicyRow";

const GUESTS = CONTAINER_RUNTIMES.filter(isGuest);
const CONTAINERS = CONTAINER_RUNTIMES.filter(
  (runtime) => !isGuest(runtime) && !isWindowsRuntime(runtime),
);

/**
 * The one computer whose container apps a project's Runs in marks: null is
 * the first mate's, and undefined is none, where the computer is chosen at
 * each start or is not in reach to say.
 */
export function markedComputer(
  repo: RepoView,
  computers: readonly DeviceSignIns[] | null,
): string | null | undefined {
  if (runsHereOnly(repo) || !repo.runsOn) return null;
  if (repo.runsOn === AUTOMATIC_COMPUTER) return undefined;
  const computer = computers?.find((each) => each.deviceId === repo.runsOn);
  return computer?.reach === "in-reach" ? computer.deviceId : undefined;
}

/** How that computer's container apps were when the page opened on it, or null until it says. */
export function useContainerApps(computer: string | null | undefined): RuntimeFact[] | null {
  const [said, setSaid] = useState<{ computer: string | null; apps: RuntimeFact[] | null }>();
  useEffect(() => {
    if (computer === undefined) return;
    let live = true;
    const more = { guests: true, windows: true, lima: true } as const;
    window.infinitary.devices.containerApps(computer, more).then(
      (apps) => live && setSaid({ computer, apps }),
      // A home from before this read refuses it, and can hold no choice of a Windows runtime.
      () => live && setSaid({ computer, apps: [] }),
    );
    return () => {
      live = false;
    };
  }, [computer]);
  // What another computer said marks nothing while this one is still asked.
  return said && said.computer === computer ? said.apps : null;
}

/** A project's Runs in row, with its chosen computer's container apps marked. */
export function ProjectRunsIn({
  repo,
  computers,
  here,
  error,
  onChoose,
}: {
  repo: RepoView;
  computers: readonly DeviceSignIns[] | null;
  /** Names the first mate's computer as this window does. */
  here: (text: string) => string;
  error?: string | undefined;
  onChoose: (runsIn: RunsIn) => void;
}) {
  const marked = markedComputer(repo, computers);
  const apps = useContainerApps(marked);
  const fact = apps?.find(({ runtime }) => runtime === repo.runsIn);
  const name = computers?.find(({ deviceId }) => deviceId === marked)?.name ?? null;
  return (
    <PolicyRow
      title={m.settingsProjectsRunsIn()}
      note={m.settingsProjectsRunsInDescription()}
      error={error}
      control={<RunsInControl repo={repo} apps={apps} onChoose={onChoose} />}
      below={fact && limaNeeds(fact, name) && <RunsInNeeds fact={fact} there={name} here={here} />}
    />
  );
}

/** What the chosen place still needs on that computer, and the command that gives it, to run there. */
export function RunsInNeeds({
  fact,
  there,
  here,
}: {
  fact: RuntimeFact;
  there: string | null;
  here: (text: string) => string;
}) {
  const needs = limaNeeds({ ...fact, command: "" }, there);
  const words = needs && wordSaid(needs)?.trim();
  if (!words) return null;
  return (
    <div className="fm-runs-in-needs" data-runs-in-needs={fact.state} role="note">
      <div>{there === null ? here(words) : words}</div>
      {fact.command && <CopyLine name="runs-in" text={fact.command} />}
    </div>
  );
}

/**
 * A project's Runs in (design skill `components/devices/RunsIn`;
 * docs/worker-environments.md, "In the app"): whether its next task's
 * commands run in a working copy on the computer, in a local container, in a
 * virtual machine on a Mac, or on a Windows PC in a Linux of its own. A cloud
 * sandbox is a place Runs on names instead. A value this build does not know
 * stays shown, as an option of its own.
 */
export function RunsInControl({
  repo,
  apps,
  onChoose,
}: {
  repo: Pick<RepoView, "runsIn">;
  apps: readonly RuntimeFact[] | null;
  onChoose: (runsIn: RunsIn) => void;
}) {
  const chosen = repo.runsIn ?? null;
  // A first mate from before Runs on named a cloud sandbox still sends one here, shown and not offered.
  const unknown = chosen !== null && (chosen === CLOUD || !runsInSchema.safeParse(chosen).success);
  const factOf = (runtime: ContainerRuntime) => apps?.find((each) => each.runtime === runtime);
  const options = (runtimes: readonly ContainerRuntime[]) =>
    runtimes.map((runtime) => {
      const fact = factOf(runtime);
      const mark = fact ? containerAppMark(fact) : "";
      return (
        <option key={runtime} value={runtime}>
          {`${runsInLabel(runtime)}${mark && FACT_GAP + mark}`}
        </option>
      );
    });
  // A Mac or a Linux computer can never have these, so its list leaves them out.
  const onWindows = WINDOWS_RUNTIMES.filter(
    (runtime) =>
      runtime === chosen || !apps || (factOf(runtime)?.state ?? "unsupported") !== "unsupported",
  );
  return (
    <select
      aria-label={m.settingsProjectsRunsIn()}
      className="fm-runs-on"
      data-runs-in=""
      value={chosen ?? ""}
      onChange={(event) => onChoose(runsInSchema.parse(event.target.value || null))}
    >
      <option value="">{runsInLabel(null)}</option>
      <optgroup label={m.settingsProjectsRunsInContainer()}>{options(CONTAINERS)}</optgroup>
      <optgroup label={m.settingsProjectsRunsInGuest()}>{options(GUESTS)}</optgroup>
      {onWindows.length > 0 && (
        <optgroup label={m.settingsProjectsRunsInWindows()}>{options(onWindows)}</optgroup>
      )}
      {unknown && (
        <option value={chosen} disabled>
          {runsInLabel(chosen)}
        </option>
      )}
    </select>
  );
}
