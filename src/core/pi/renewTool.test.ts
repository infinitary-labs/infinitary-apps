/**
 * What the handoff file a crewmate renews from must be (issue #547, "Option
 * to continue in a fresh conversation instead of summarizing"): a UTF-8 file inside the task's evidence folder, whole and
 * within the limit.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_HANDOFF_LENGTH, renewalAskSchema } from "@shared/workTools";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readHandoffFile } from "./renewTool";

let root: string;
let evidence: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "renew-"));
  evidence = join(root, "evidence");
  await mkdir(evidence);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it("reads the file word for word", async () => {
  const text = "## Next action\r\nRun the parser on the second folder: zażółć.\n";
  await writeFile(join(evidence, "NEXT_STEPS.md"), text);

  expect(await readHandoffFile("NEXT_STEPS.md", evidence)).toBe(text);
});

it("refuses a file outside the evidence folder", async () => {
  await writeFile(join(root, "outside.md"), "elsewhere");

  await expect(readHandoffFile(join("..", "outside.md"), evidence)).rejects.toThrow(
    "inside your evidence folder",
  );
  await expect(readHandoffFile(join(root, "outside.md"), evidence)).rejects.toThrow(
    "inside your evidence folder",
  );
});

it("refuses a longer file whole, with its count", async () => {
  await writeFile(join(evidence, "long.md"), "a".repeat(MAX_HANDOFF_LENGTH + 1));

  await expect(readHandoffFile("long.md", evidence)).rejects.toThrow("32,001 characters");
});

it("refuses a missing, empty or non-UTF-8 file, and a folder", async () => {
  await writeFile(join(evidence, "empty.md"), " \n");
  await writeFile(join(evidence, "binary.md"), Buffer.from([0xff, 0xfe, 0xfd]));
  await mkdir(join(evidence, "folder"));

  await expect(readHandoffFile("absent.md", evidence)).rejects.toThrow("not found");
  await expect(readHandoffFile("empty.md", evidence)).rejects.toThrow("empty");
  await expect(readHandoffFile("binary.md", evidence)).rejects.toThrow("UTF-8");
  await expect(readHandoffFile("folder", evidence)).rejects.toThrow(/regular file|EISDIR/);
});

it("keeps a byte order mark and counts the limit in characters", async () => {
  const text = `\uFEFF${"\u{1F6A2}".repeat(MAX_HANDOFF_LENGTH - 1)}`;
  await writeFile(join(evidence, "NEXT_STEPS.md"), text);

  expect(await readHandoffFile("NEXT_STEPS.md", evidence)).toBe(text);
  expect(renewalAskSchema.safeParse({ handoff: text }).success).toBe(true);
});
