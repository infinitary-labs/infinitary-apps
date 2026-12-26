import { closeSync, openSync, writeFileSync } from "node:fs";
import { vi } from "vitest";
vi.mock("../workspace/linkFiles", async (original) => {
  const real = await original<typeof import("../workspace/linkFiles")>();
  return { ...real, writeOver: (path: string, bytes: Uint8Array) => { const fd = openSync(path, 'r+'); try { writeFileSync(fd, bytes); } finally { closeSync(fd); } } };
});
await import("./workTakeover.property.test");
