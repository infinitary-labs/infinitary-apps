/**
 * @journey-area src/core/storage/cardStore.ts
 * @journey-area src/core/orchestrator/endedCards.ts
 * @journey-area src/shared/cardInventory.ts
 * @journey-area src/renderer/src/plugins/panelPoint.ts
 */
import { cpSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { scratchDir } from "../helpers/scratchDirs";

export function seedCardInventory(): string {
  const userDataDir = scratchDir("infinitary-card-inventory-");
  const workspace = join(userDataDir, "fleet", "personal");
  mkdirSync(workspace, { recursive: true });
  cpSync(
    join(process.cwd(), "tests", "fixtures", "card-inventory"),
    join(workspace, "card-inventory"),
    { recursive: true },
  );
  const db = openDatabase(userDataDir);
  const store = new CardStore(db);
  const createdAt = Date.now() - 10_000;
  for (const card of [
    { id: "harbour-report", title: "Harbour report", createdAt },
    { id: "tide-report", title: "Tide report", createdAt: createdAt + 1, minimized: true as const },
  ]) {
    store.upsert({
      ...card,
      author: "firstmate",
      priority: 50,
      meta: "Reports",
      body: `<p>${card.title} is ready.</p>`,
      status: "ready",
      actions: [],
    });
  }
  db.close();
  return userDataDir;
}
