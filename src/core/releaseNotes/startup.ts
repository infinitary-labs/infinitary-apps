import { existsSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import type { CardPicture } from "@shared/cards";
import type { FirstRunRecord } from "@shared/firstRun";
import {
  type ReleaseIdentity,
  type ReleaseTrackingRecord,
  starAskOf,
} from "@shared/releaseTracking";
import { compareSemver, parseSemver } from "@shared/semver";
import { type LaunchOutcome, recordLaunch, type TrackingStore } from "../releaseTracking";
import {
  type HeroPicture,
  highlights,
  type NoteText,
  renderNote,
  type ShownPicture,
} from "./briefing";
import { type Catalog, PACKAGED_PICTURES_DIR, verifyCatalogAsync } from "./catalog";
import { listedEntries, type Selection, selectEntries } from "./select";
import { starAskDue, withStarAskShown } from "./starAsk";

/**
 * The startup release note (docs/release-notes.md "The startup note"). After
 * saved-data compatibility, migrations, restored cards and first-run
 * eligibility, and before the window's first card snapshot: one ordinary
 * Firstmate note per forward upgrade, placed on top of the stack and
 * committed with its baseline and delivery stamp in one transaction. The
 * captain's FI3-608 choices, as revised on FI3-706 and FI3-1164: a legacy
 * profile with no recorded history gets every recorded change once; a first
 * installation gets no note, and records its version quietly once setup and
 * the welcome are finished or skipped. Nothing here reads the network or
 * calls a model.
 */

export type CatalogLoad =
  | {
      kind: "ok";
      catalog: Catalog;
      picturesDir: string;
    }
  | { kind: "unavailable" };

/**
 * Reads and parses `release-notes.json` off the main thread, interning
 * repeated historical `entryIds` across `releases` into transferable
 * `Uint32Array` buffers so `postMessage` deserialization does not block the
 * main thread.
 */
// i18n-exempt: worker script evaluated off-thread by node:worker_threads
const READ_CATALOG_WORKER = `(() => {
const { readFileSync } = require("node:fs");
const { parentPort, workerData } = require("node:worker_threads");
try {
  const value = JSON.parse(readFileSync(workerData.file, "utf8"));
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    value.schema !== 1 ||
    !value.release ||
    typeof value.release !== "object" ||
    Array.isArray(value.release) ||
    value.release.version !== workerData.version ||
    typeof value.release.sourceCommit !== "string" ||
    !Array.isArray(value.entries) ||
    !Array.isArray(value.releases)
  ) {
    parentPort.postMessage({ kind: "unavailable" });
    return;
  }
  let totalIds = 0;
  for (let i = 0; i < value.releases.length; i += 1) {
    const release = value.releases[i];
    if (!release || typeof release !== "object" || Array.isArray(release) || !Array.isArray(release.entryIds)) {
      parentPort.postMessage({ kind: "unavailable" });
      return;
    }
    totalIds += release.entryIds.length;
  }
  const idMap = new Map();
  const idTable = [];
  const flat = new Uint32Array(totalIds);
  const counts = new Uint32Array(value.releases.length);
  const releases = new Array(value.releases.length);
  let pos = 0;
  for (let i = 0; i < value.releases.length; i += 1) {
    const release = value.releases[i];
    const ids = release.entryIds;
    counts[i] = ids.length;
    for (let j = 0; j < ids.length; j += 1) {
      const id = ids[j];
      if (typeof id !== "string") {
        parentPort.postMessage({ kind: "unavailable" });
        return;
      }
      let idx = idMap.get(id);
      if (idx === undefined) {
        idx = idTable.length;
        idMap.set(id, idx);
        idTable.push(id);
      }
      flat[pos++] = idx;
    }
    const { entryIds: _ids, ...rest } = release;
    releases[i] = rest;
  }
  parentPort.postMessage(
    {
      kind: "packed",
      schema: value.schema,
      release: value.release,
      entries: value.entries,
      releases,
      ...(value.pictures !== undefined ? { pictures: value.pictures } : {}),
      idTable,
      flat,
      counts,
    },
    [flat.buffer, counts.buffer],
  );
} catch {
  parentPort.postMessage({ kind: "unavailable" });
}
})();`;

type PackedCatalogMessage =
  | { kind: "unavailable" }
  | {
      kind: "packed";
      schema: unknown;
      release: { version: string; sourceCommit: string };
      entries: unknown[];
      releases: Record<string, unknown>[];
      pictures?: unknown;
      idTable: string[];
      flat: Uint32Array;
      counts: Uint32Array;
    };

function readPackedCatalogOffThread(file: string, version: string): Promise<PackedCatalogMessage> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (message: PackedCatalogMessage) => {
      if (settled) return;
      settled = true;
      resolve(message);
    };
    let worker: Worker;
    try {
      worker = new Worker(READ_CATALOG_WORKER, { eval: true, workerData: { file, version } });
    } catch {
      finish({ kind: "unavailable" });
      return;
    }
    worker.once("message", (message: PackedCatalogMessage) => {
      void worker.terminate();
      finish(message);
    });
    worker.once("error", () => {
      void worker.terminate();
      finish({ kind: "unavailable" });
    });
    worker.once("exit", () => {
      finish({ kind: "unavailable" });
    });
  });
}

async function unpackReleases(
  releases: Record<string, unknown>[],
  idTable: string[],
  flat: Uint32Array,
  counts: Uint32Array,
  sliceMs = 4,
): Promise<Record<string, unknown>[]> {
  let pos = 0;
  let deadline = performance.now() + sliceMs;
  for (let i = 0; i < releases.length; i += 1) {
    const count = counts[i] ?? 0;
    const entryIds = new Array<string>(count);
    for (let j = 0; j < count; j += 1) entryIds[j] = idTable[flat[pos++] as number] as string;
    const release = releases[i];
    if (release) release.entryIds = entryIds;
    if ((i + 1) % 16 === 0 && performance.now() >= deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      deadline = performance.now() + sliceMs;
    }
  }
  return releases;
}

/**
 * The catalog in `resourcesDir`, for exactly the running version, loaded and
 * verified off the synchronous startup path: file reading and `JSON.parse` run
 * in a worker thread, and unpacking plus `verifyCatalogAsync` yield in short
 * slices on the main thread. Missing, unreadable, placeholder or inconsistent
 * data is unavailable.
 */
export async function loadCatalog(resourcesDir: string, version: string): Promise<CatalogLoad> {
  const file = join(resourcesDir, "release-notes.json");
  try {
    const message = await readPackedCatalogOffThread(file, version);
    if (message.kind !== "packed") return { kind: "unavailable" };
    const releases = await unpackReleases(
      message.releases,
      message.idTable,
      message.flat,
      message.counts,
    );
    const catalog = {
      schema: message.schema,
      release: message.release,
      entries: message.entries,
      releases,
      ...(message.pictures !== undefined ? { pictures: message.pictures } : {}),
    };
    if (
      (await verifyCatalogAsync(catalog, { version, sourceCommit: message.release.sourceCommit }))
        .length > 0
    )
      return { kind: "unavailable" };
    return {
      kind: "ok",
      catalog: catalog as unknown as Catalog,
      picturesDir: join(resourcesDir, PACKAGED_PICTURES_DIR),
    };
  } catch {
    return { kind: "unavailable" };
  }
}

export type ReleaseNotesOutcome =
  | LaunchOutcome
  | "delivered"
  /** A first installation's quiet record waits on setup and the welcome. */
  | "waiting"
  | "failed";

export type ReleaseNotesDeps = {
  settings: TrackingStore & { getFirstRun(): FirstRunRecord };
  /** Whether this card is still on the stack. */
  isOpen: (cardId: string) => boolean;
  catalog: () => CatalogLoad | Promise<CatalogLoad>;
  /**
   * `CardService.addRecordedFirstmateNote`, on top of the stack: commits the
   * note, its answer and whatever `record` writes together, then publishes.
   */
  createNote: (
    note: NoteText & { pictures?: CardPicture[] },
    record: (cardId: string) => void,
  ) => void;
  /**
   * Copies one hero picture where card pictures are kept, through the card
   * picture checks, so the note still shows it after the next upgrade
   * replaces this build's files; undefined when the file is missing or
   * refused.
   */
  keepPicture: (file: string) => (ShownPicture & { id: string }) | undefined;
  /** A github.com sign-in is on file, for the star ask (./starAsk). */
  githubSignedIn: () => boolean;
  now: () => number;
};

/**
 * A profile that came from a version with no tracking and has recorded no
 * step since: no previous version and no delivery. 0.1.28-alpha.23 seeded
 * such profiles' baseline silently; an upgrade, a downgrade or a delivery
 * each fills one of these fields, and a fresh profile is never one.
 */
function unrecorded(tracking: ReleaseTrackingRecord): boolean {
  return (
    tracking.profile === "legacy" &&
    tracking.previous === null &&
    Object.keys(tracking.deliveries).length === 0
  );
}

type PlannedDecision =
  | { kind: "record" }
  | { kind: "unchanged" }
  | { kind: "first-installation" }
  | { kind: "history"; tracking: ReleaseTrackingRecord; known: ReleaseIdentity | null }
  | { kind: "upgrade"; tracking: ReleaseTrackingRecord; known: ReleaseIdentity };

export class ReleaseNotesService {
  private waiting = false;
  private catalogLoad: Promise<CatalogLoad> | undefined;

  constructor(
    private readonly deps: ReleaseNotesDeps,
    private readonly identity: {
      version: string;
      source: string | null | (() => Promise<string | null>);
    },
  ) {}

  /** A first installation's record is waiting, so setup and card changes are worth a look. */
  get awaitingWelcome(): boolean {
    return this.waiting;
  }

  /** Never throws: a failed commit rolls back whole, and the next launch retries. */
  async reconcile(): Promise<ReleaseNotesOutcome> {
    try {
      return await this.decide();
    } catch (error) {
      console.warn("[release-notes] this launch could not be reconciled:", error);
      return "failed";
    }
  }

  private async resolveSource(): Promise<string | null> {
    const { source } = this.identity;
    return typeof source === "function" ? await source() : source;
  }

  private async loadCatalogOnce(): Promise<CatalogLoad> {
    if (!this.catalogLoad) {
      const pending = Promise.resolve(this.deps.catalog()).finally(() => {
        if (this.catalogLoad === pending) this.catalogLoad = undefined;
      });
      this.catalogLoad = pending;
    }
    return this.catalogLoad;
  }

  private record(source: string | null): ReleaseNotesOutcome {
    this.waiting = false;
    return recordLaunch(
      this.deps.settings,
      { version: this.identity.version, source },
      this.deps.now,
    ).outcome;
  }

  private planDecision(): PlannedDecision {
    const { version } = this.identity;
    if (!parseSemver(version)) return { kind: "record" };
    const tracking = this.deps.settings.getReleaseTracking();
    const baseline = tracking.baseline;
    const known = baseline && parseSemver(baseline.version) ? baseline : null;
    if (known?.version === version) return { kind: "unchanged" };
    // No known version: a first installation records it quietly after its
    // welcome; a legacy profile with no recorded history gets every
    // recorded change; anything else (a fresh profile's corrupt baseline)
    // invents no history.
    if (!known) {
      if (baseline === null && tracking.profile === "fresh") return { kind: "first-installation" };
      return unrecorded(tracking) ? { kind: "history", tracking, known: null } : { kind: "record" };
    }
    // A downgrade records the lower version with no note; a version already
    // delivered is never delivered again, open or closed.
    if ((compareSemver(version, known.version) ?? 0) < 0 || tracking.deliveries[version])
      return { kind: "record" };
    // A baseline seeded silently from a version with no record.
    if (unrecorded(tracking)) return { kind: "history", tracking, known };
    return { kind: "upgrade", tracking, known };
  }

  private async decide(): Promise<ReleaseNotesOutcome> {
    const plan = this.planDecision();
    switch (plan.kind) {
      case "unchanged":
        this.waiting = false;
        return "unchanged";
      case "first-installation":
        return this.firstInstallation();
      case "record": {
        if (!parseSemver(this.identity.version)) return this.record(null);
        const source = await this.resolveSource();
        const fresh = this.planDecision();
        if (fresh.kind === "unchanged") {
          this.waiting = false;
          return "unchanged";
        }
        return this.record(source);
      }
      case "history":
      case "upgrade": {
        const [load, source] = await Promise.all([this.loadCatalogOnce(), this.resolveSource()]);
        // Re-read tracking after awaiting so concurrent updates (such as StarRead
        // saving a star answer) are preserved and a second look never double-delivers.
        const fresh = this.planDecision();
        switch (fresh.kind) {
          case "unchanged":
            this.waiting = false;
            return "unchanged";
          case "first-installation":
            return this.firstInstallation(source);
          case "record":
            return this.record(source);
          case "history":
            return this.history(fresh.tracking, fresh.known, load, source);
          case "upgrade":
            return this.upgrade(fresh.tracking, fresh.known, load, source);
        }
      }
    }
  }

  private upgrade(
    tracking: ReleaseTrackingRecord,
    known: ReleaseIdentity,
    load: CatalogLoad,
    source: string | null,
  ): ReleaseNotesOutcome {
    const { version } = this.identity;
    this.waiting = false;
    const selection = selectEntries({
      catalog: load.kind === "ok" ? load.catalog : null,
      from: known.version,
      to: version,
      delivered: new Set(Object.values(tracking.deliveries).flatMap((d) => d.entryIds)),
      unresolved: tracking.unresolved,
      mode: "upgrade",
    });
    return this.deliver(tracking, known, selection, "upgrade", load, source);
  }

  /**
   * Every change the catalog records, once, for an earlier version that kept
   * no record of what it had seen. With no readable notes it falls back to
   * the ordinary path: an honest note after a known baseline, otherwise a
   * silent record that keeps the profile unrecorded for the next upgrade.
   */
  private history(
    tracking: ReleaseTrackingRecord,
    known: ReleaseIdentity | null,
    load: CatalogLoad,
    source: string | null,
  ): ReleaseNotesOutcome {
    const selection =
      load.kind === "ok"
        ? selectEntries({
            catalog: load.catalog,
            from: null,
            to: this.identity.version,
            delivered: new Set(),
            unresolved: tracking.unresolved,
            mode: "history",
          })
        : null;
    if (!selection || selection.coverage === "unavailable" || listedEntries(selection).length === 0)
      return known ? this.upgrade(tracking, known, load, source) : this.record(source);
    this.waiting = false;
    return this.deliver(tracking, known, selection, "history", load, source);
  }

  /**
   * A clean new installation shows no note (FI3-1164, the captain's call
   * for a clean first launch): nothing interrupts the stage greeting (or a
   * saved welcome card from an earlier install). Once the first turn lands
   * (or the saved welcome card is put away), this version is recorded quietly
   * as the baseline the next upgrade's note measures from; until then nothing
   * is written, so a restart still finds a fresh profile.
   */
  private async firstInstallation(resolvedSource?: string | null): Promise<ReleaseNotesOutcome> {
    const { welcomeState, welcomeCardId, greetingState, firstTurnAt } =
      this.deps.settings.getFirstRun();
    const settled =
      welcomeState === undefined ||
      welcomeState === "skipped" ||
      (welcomeState === "consumed" &&
        (greetingState === "stage"
          ? firstTurnAt !== null
          : welcomeCardId === undefined || !this.deps.isOpen(welcomeCardId)));
    if (!settled) {
      this.waiting = true;
      return "waiting";
    }
    const source = resolvedSource === undefined ? await this.resolveSource() : resolvedSource;
    const fresh = this.planDecision();
    if (fresh.kind === "unchanged") {
      this.waiting = false;
      return "unchanged";
    }
    return this.record(source);
  }

  /**
   * The highlights' hero pairs this build carries, copied where card pictures
   * are kept. A highlight whose pair is not both in the catalog and on disk
   * reads as text only.
   */
  private heroPictures(
    selection: Selection,
    load: CatalogLoad,
  ): { shown: Map<string, HeroPicture>; pictures: CardPicture[] } {
    const shown = new Map<string, HeroPicture>();
    const pictures: CardPicture[] = [];
    if (load.kind !== "ok") return { shown, pictures };
    const shipped = load.catalog.pictures ?? {};
    for (const entry of highlights(listedEntries(selection))) {
      const pair = entry.picture;
      if (!pair || !(pair.dark in shipped) || !(pair.light in shipped)) continue;
      const files = [pair.dark, pair.light].map((file) => join(load.picturesDir, file));
      // Half a pair keeps nothing: the highlight reads as text.
      if (!files.every((file) => existsSync(file))) continue;
      const dark = this.deps.keepPicture(files[0] as string);
      const light = dark && this.deps.keepPicture(files[1] as string);
      if (!dark || !light) continue;
      shown.set(entry.id, { alt: pair.alt, dark, light });
      // Each picture stands alone in the body, so each is a group of its own.
      for (const { id, width, height } of [dark, light])
        pictures.push({ id, alt: pair.alt, width, height, group: pictures.length });
    }
    return { shown, pictures };
  }

  private deliver(
    tracking: ReleaseTrackingRecord,
    known: ReleaseIdentity | null,
    selection: Selection,
    mode: "upgrade" | "history",
    load: CatalogLoad,
    source: string | null,
  ): ReleaseNotesOutcome {
    const { version } = this.identity;
    const { shown, pictures } = this.heroPictures(selection, load);
    const now = this.deps.now();
    const starAsk = starAskDue({
      listsChanges: selection.coverage !== "unavailable" && listedEntries(selection).length > 0,
      thirdCrewmateDoneAt: this.deps.settings.getFirstRun().thirdCrewmateDoneAt,
      githubSignedIn: this.deps.githubSignedIn(),
      ask: starAskOf(tracking),
      now,
    });
    const note = renderNote({
      mode,
      from: mode === "upgrade" ? (known?.version ?? null) : null,
      to: version,
      selection,
      pictures: shown,
      starAsk,
    });
    this.deps.createNote({ ...note, ...(pictures.length > 0 ? { pictures } : {}) }, (cardId) => {
      this.deps.settings.setReleaseTracking({
        ...tracking,
        baseline: { version, source, recordedAt: now },
        previous: known,
        deliveries: {
          ...tracking.deliveries,
          [version]: {
            boundary: { version: known?.version ?? null, source: known?.source ?? null },
            entryIds: listedEntries(selection).map((entry) => entry.id),
            coverage: selection.coverage,
            cardId,
            deliveredAt: now,
          },
        },
        unresolved: selection.unresolved,
        // Stamped with the delivery, so a failed write never counts a show.
        ...(starAsk ? { starAsk: withStarAskShown(tracking, now) } : {}),
      });
    });
    return "delivered";
  }
}
