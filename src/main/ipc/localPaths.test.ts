import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existingLocalPaths, resolveLocalPath, revealLocalPath } from "./localPaths";

// The ask: "can we make it so infinitary allows me to click the dir?" - a
// press on a path a card names shows it in the file browser, and only an
// item that is there links.

let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "local-paths-"));
  await mkdir(join(home, "Application Support", "evidence"), { recursive: true });
  await writeFile(join(home, "Application Support", "evidence", "report.pdf"), "%PDF-1.7\n");
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe("resolveLocalPath", () => {
  it("reads ~/ as this account's home and refuses words that are not absolute", () => {
    expect(resolveLocalPath("~/Downloads/a.txt", "/Users/sam")).toBe("/Users/sam/Downloads/a.txt");
    expect(resolveLocalPath("/tmp/../etc", "/Users/sam")).toBe("/etc");
    expect(resolveLocalPath("Downloads/a.txt", "/Users/sam")).toBeNull();
  });
});

describe("existingLocalPaths", () => {
  it("answers the written paths that name a file or folder here, as written", async () => {
    const folder = join(home, "Application Support", "evidence");
    const asked = [
      join(home, "Application"),
      folder,
      "~/Application Support/evidence/report.pdf",
      `${folder}, as`,
      "relative/report.pdf",
    ];
    expect(await existingLocalPaths(asked, { home })).toEqual([
      folder,
      "~/Application Support/evidence/report.pdf",
    ]);
  });
});

describe("revealLocalPath", () => {
  it("shows an item that is there in its folder, and nothing for one that is not", async () => {
    const shown: string[] = [];
    const system = { home, showItemInFolder: (path: string) => shown.push(path) };
    expect(await revealLocalPath("~/Application Support/evidence/report.pdf", system)).toEqual({
      ok: true,
    });
    expect(await revealLocalPath(join(home, "gone"), system)).toEqual({
      ok: false,
      missing: true,
    });
    expect(await revealLocalPath("evidence", system)).toEqual({ ok: false, missing: true });
    expect(shown).toEqual([join(home, "Application Support", "evidence", "report.pdf")]);
  });
});
