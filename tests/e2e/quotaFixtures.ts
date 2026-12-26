import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type ModelsCatalogView,
  modelsCatalogViewSchema,
  type QuotaSnapshotView,
  quotaSnapshotViewSchema,
} from "../../src/shared/quota";
import { scratchDir } from "../helpers/scratchDirs";
import {
  seedAccountAuth,
  seedAccountRegistry,
  seedAccountRoot,
  seedAccountStore,
} from "./accountFixtures";

/** The reading a journey supplies: the fixture reader stamps `fetchedAt` when it is left out. */
export type QuotaFixtureSnapshot = Omit<QuotaSnapshotView, "fetchedAt"> & { fetchedAt?: number };

/**
 * INF-2394 measure 4: the finished-reading stand-in owns both files consumed by quota fixtures.
 * The journey supplies its actual readings and timestamps, never a second file envelope.
 * The catalog is optional, as it is to the reader: without one, routing runs on the slots alone.
 * Each file is checked against the schema the reader parses it with, so a reading the app would
 * refuse fails here, at the journey's own line, rather than as a quietly empty allowance.
 * @journey-area src/core/quota/
 */
export function seedQuotaFixture(
  dir: string,
  snapshot: QuotaFixtureSnapshot,
  catalog?: ModelsCatalogView,
): string {
  quotaSnapshotViewSchema.parse({ fetchedAt: Date.now(), ...snapshot });
  if (catalog) modelsCatalogViewSchema.parse(catalog);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "snapshot.json"), JSON.stringify(snapshot));
  if (catalog) writeFileSync(join(dir, "models.json"), JSON.stringify(catalog));
  return dir;
}

/**
 * A home whose one subscription, a Grok account named Crew, has a weekly
 * reading that also holds what a provider reports of the person: their email
 * and their credits. Gives the app's environment.
 */
export function seedGrokAllowance(
  userDataDir: string,
  grok: { accountId: string; email: string; left: number; resets: string },
): Record<string, string> {
  seedAccountRoot(userDataDir);
  seedAccountStore(userDataDir, "xai", grok.accountId);
  seedAccountAuth(userDataDir, "xai", grok.accountId, {
    xai: { type: "api_key", key: "disposable-key" },
  });
  seedAccountRegistry(userDataDir, [
    {
      id: grok.accountId,
      providerId: "xai",
      kind: "api_key",
      label: "Crew",
      enabled: true,
      createdAt: 1,
    },
  ]);
  const dir = seedQuotaFixture(scratchDir("infinitary-quota-fixture-"), {
    generatedAt: "2026-12-21T00:00:00.000Z",
    providers: [
      {
        provider: "grok",
        label: "Grok",
        accountId: grok.accountId,
        accountLabel: "Crew",
        account: grok.email,
        status: "ok",
        stale: false,
        windows: [
          {
            id: "weekly",
            label: "weekly",
            percentRemaining: grok.left,
            pace: "behind",
            resetText: grok.resets,
          },
        ],
        credits: { state: "available", usedPercent: 10 },
      },
    ],
  });
  return { INFINITARY_QUOTA_FIXTURE_DIR: dir };
}
