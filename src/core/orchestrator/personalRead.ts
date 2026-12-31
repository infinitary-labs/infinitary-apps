import { basename } from "node:path";
import { COMPUTER, PLACE_SAID } from "@shared/deviceNames";
import { said, saidPart } from "@shared/i18n/said";
import { PERSONAL_READ_FIELD, type PersonalRead, personalReadOf } from "@shared/personalSet";
import { LOCAL_MACHINE_ID } from "../session/session";
import type { CrewCore } from "./crewCore";

/**
 * Names on the timeline the version of the home's personal instructions
 * and skills a conversation read as it opened, and where, once each time
 * it moves: the record's Info tab shows the newest (docs/personal-resources.md).
 * `withPlugins` is false when the task's policy keeps Claude Code plugin
 * skills out, so the version named is of the set the session read.
 */
export async function notePersonalRead(
  core: Pick<CrewCore, "options">,
  taskId: string,
  machine: string,
  withPlugins: boolean,
  /** The folder the conversation's account read in place of Home, when it did. */
  folder?: string,
): Promise<void> {
  const local = machine === LOCAL_MACHINE_ID;
  const version = local
    ? await core.options.personalVersion?.(withPlugins, folder)
    : core.options.machines?.personalOf?.(taskId);
  if (!version) return;
  const there = local ? undefined : { name: core.options.machines?.nameOf(machine) };
  const computer = there && (there.name ?? `another ${COMPUTER.one}`);
  const last = personalReadOf(core.options.tasks.timeline(taskId));
  const where = last && ("home" in last ? undefined : last.computer);
  const source = folder === undefined ? undefined : basename(folder);
  if (last?.version === version.version && where === computer && last.source === source) return;
  const named = source === undefined ? {} : { source };
  const read: PersonalRead = computer
    ? { ...version, computer, ...named }
    : { ...version, home: true, ...named };
  core.options.tasks.note(
    taskId,
    said(source === undefined ? "recordNoteCrewPersonalRead" : "recordNoteCrewPersonalReadFolder", {
      version: version.version.slice(0, 12),
      computer: there ? (there.name ?? saidPart("recordNoteCrewAnotherComputer")) : PLACE_SAID.this,
      ...named,
    }),
    { news: false, data: { [PERSONAL_READ_FIELD]: read } },
  );
}
