import * as m from "@shared/i18n/messages.generated";
import { PLACED_EVENTS_MAX_PER_REQUEST, type PlacedEventRecord } from "@shared/work";
import { contractChange } from "../connection/contractChanges";

export const ANTIGRAVITY_ON_COMPUTERS = contractChange("antigravity-on-computers");

/**
 * Whether the home lacks the change a backend's conversations there need
 * (`antigravity-on-computers`, `cursor-agent-on-computers`): an older home
 * cannot read their state, so their events wait for a home that can.
 */
export type HomeLacks = (backend: string | null | undefined) => boolean;

type PendingEvents = {
  state: { kept: number };
  through: number;
  outbox: readonly PlacedEventRecord[];
};

function pending({ outbox, through, state }: PendingEvents): PlacedEventRecord[] {
  return outbox.filter((record) => record.seq > Math.max(through, state.kept));
}

/**
 * The next events to send, only those on disk here (`synced`). An older home
 * can keep the compatible prefix, but cannot acknowledge across a gap.
 */
export function eventsForHome(
  queue: PendingEvents & { synced: number },
  homeLacks: HomeLacks,
): PlacedEventRecord[] {
  const batch = pending(queue)
    .filter((record) => record.seq <= queue.synced)
    .slice(0, PLACED_EVENTS_MAX_PER_REQUEST);
  const firstUnknown = batch.findIndex((record) => comesFromLacked(record, homeLacks));
  return firstUnknown === -1 ? batch : batch.slice(0, firstUnknown);
}

function comesFromLacked({ event }: PlacedEventRecord, homeLacks: HomeLacks): boolean {
  return event.type === "turn_ended" && homeLacks(event.state?.backend);
}

/** A save waits for every event, including the end it asks a running turn to send. */
export function checkSaveForHome(
  held: Iterable<
    PendingEvents & { backend: string | null; state: { running?: unknown }; removed: boolean }
  >,
  homeLacks: HomeLacks,
): void {
  for (const each of held) {
    if (each.removed) continue;
    if (
      (homeLacks(each.backend) && each.state.running) ||
      pending(each).some((record) => comesFromLacked(record, homeLacks))
    ) {
      throw new Error(m.commandHomeUpdate());
    }
  }
}
