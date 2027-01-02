/**
 * The end of a held version's checks (docs/forge.md, "A held batch"). The hold is set by the
 * first failure while other checks still run, so what ends later is kept with it, and the batch's
 * repair hears once when none runs any more. Pure steps over one reading and the saved record.
 */
import type { BatchHold, BatchRecord } from "@shared/batches";
import { ownCheckName, redChecks } from "@shared/checkNames";
import { type ForgeCheckState, isRedCheckState, waitsToStart } from "@shared/checkSnapshot";
import type { ForgeCheck, ForgeChecks } from "../forge";
import { hold } from "./heldBatch";
import { heldChecks, redNames } from "./redChecks";
import { type BatchItem, notStartedOn } from "./workflows";

/** A failed check, with each other check there whose name ends with its own. */
export type EndedCheck = { name: string; also: { name: string; state: ForgeCheckState }[] };

/** What the checks of one version came to once none of them ran any more. */
export type ChecksEnd = { failed: EndedCheck[]; cancelled: string[]; recovered: string[] };

/** The facts kept about the failed checks of one version, a hold's or an early run's. */
type Kept = Pick<BatchHold, "checks" | "notRun" | "told" | "everRed">;

/** Whether a check of the reading still runs, or undefined where the reading cannot say. */
function stillRuns(items: readonly ForgeCheck[], checks: ForgeChecks): boolean | undefined {
  if (items.some((item) => item.state === "pending" && !waitsToStart(item))) return true;
  return checks.complete === false || checks.problem || checks.notStarted ? undefined : false;
}

/** Each other check whose name ends with a failed one's own, in its worst state there. */
function namedAfter(name: string, items: readonly ForgeCheck[]): EndedCheck["also"] {
  const own = ` ${ownCheckName(name)}`;
  const also = new Map<string, ForgeCheckState>();
  for (const item of items) {
    if (item.name === name || item.state === "skipped" || !item.name.endsWith(own)) continue;
    if (!isRedCheckState(also.get(item.name) ?? "success")) also.set(item.name, item.state);
  }
  return [...also].map(([other, state]) => ({ name: other, state }));
}

/**
 * What a reading adds to the facts kept about a version's failed checks, `found` the ones it
 * names, and what the version's checks came to when they ended with it: none runs now, and the
 * last end told was before a check ran again, or a check has failed or passed since. A reading
 * that cannot say whether a check runs ends nothing and keeps what was told.
 */
export function afterReading(
  before: Kept | undefined,
  found: Kept,
  items: readonly ForgeCheck[],
  checks: ForgeChecks,
): { kept: Pick<Kept, "told" | "everRed">; end?: ChecksEnd } {
  const red = new Set(redNames(items));
  const { failed, cancelled, unknown } = redChecks(
    found.checks.filter((name) => red.has(name)),
    found.notRun,
  );
  const names = [...failed, ...unknown];
  const passed = new Set(
    checks.items
      .filter((item) => item.state === "success" && !red.has(item.name))
      .map((item) => item.name),
  );
  const everRed = [...new Set([...(before?.everRed ?? before?.checks ?? []), ...found.checks])];
  const runs = stillRuns(items, checks);
  const told = runs ? undefined : before?.told;
  const news =
    !told ||
    names.some((name) => !told.includes(name) || before?.notRun?.includes(name)) ||
    told.some((name) => passed.has(name));
  const ended = runs === false && news;
  const now = ended ? names : told;
  return {
    kept: {
      ...(now ? { told: now } : {}),
      ...(everRed.length > found.checks.length ? { everRed } : {}),
    },
    ...(ended
      ? {
          end: {
            failed: names.map((name) => ({ name, also: namedAfter(name, items) })),
            cancelled,
            recovered: everRed.filter((name) => passed.has(name)),
          },
        }
      : {}),
  };
}

/**
 * The record with its open batch held for the failed checks of a reading, and what that version's
 * checks came to when they ended with it (`afterReading`). A reading with no failed check changes
 * only what a hold for failed checks already keeps.
 */
export function holdForChecks(
  record: BatchRecord,
  items: readonly BatchItem[],
  checks: ForgeChecks,
  at: number,
): { record: BatchRecord; fresh: boolean; end?: ChecksEnd } {
  const open = record.open;
  const held =
    open?.hold?.reason === "checks" && open.hold.head === open.head ? open.hold : undefined;
  const red = redNames(items).length > 0;
  if (!open || (!red && !held)) return { record, fresh: false };
  const { told: _told, everRed: _everRed, ...as } = held ?? { checks: [] };
  const found = red
    ? { ...heldChecks(items, checks), ...notStartedOn(items, record, open.branch) }
    : as;
  const { kept, end } = afterReading(held, found, items, checks);
  return {
    ...hold(record, { ...found, ...kept, at, head: open.head, reason: "checks" }),
    ...(end ? { end } : {}),
  };
}
