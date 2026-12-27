import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * @journey-area src/core/pi/customApiFileSource.ts
 */
export function decisionConnectionFile(text: string) {
  return (home: string) => {
    const folder = join(home, "InfWorkflow");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "models.json"), text);
  };
}
