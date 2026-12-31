import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";

// The operating system's refusal to list a folder, which a user that may read anything never meets.
vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs/promises")>()),
  readdir: () => Promise.reject(Object.assign(new Error("denied"), { code: "EACCES" })),
}));

it("refuses a folder the system will not list, whoever asks", async () => {
  const { checkPersonalSource } = await import("./personalFolder");
  const folder = scratchDir("infinitary-personal-denied-");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "CLAUDE.md"), "x");
  expect(await checkPersonalSource(folder)).toEqual({ ok: false, why: "unreadable" });
});
