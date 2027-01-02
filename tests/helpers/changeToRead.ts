/**
 * The change a reader opens from a merge card, as the window's journeys, a paired browser's and both phone apps'
 * read it (docs/card-authoring.md, "Reading a change's lines").
 */
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CHANGE_LINES_PAGE } from "../../src/shared/changeLines";
import { baseEnv } from "./standInGh";

export const CHANGE_BRANCH = "inf/price-total";

export const CODE = "src/price.ts";
export const LONG = "src/long.ts";
/** More lines than two answers hold. */
export const LONG_LINES = CHANGE_LINES_PAGE * 2 + 500;
export const WIDE = "src/wide.txt";
export const WIDE_LINE = 1_500_000;
/** What the code file's reordering and invisible characters, and its page-like text, read as. */
export const MARKED_LINE =
  '"admin⟨U+202E⟩ ⟨U+2066⟩// only admins⟨U+2069⟩ ⟨U+2066⟩") grant(⟨U+200B⟩)';
export const PAGE_LIKE = '<h1 id="planted">not a page</h1>';
export const RENAMED = { from: "src/list.ts", to: "src/items.ts" };
/** Files that only make the list long; the change holds over a thousand. */
const MANY = 1_000;

/** A file the change renames and edits in a few places. */
const LIST = `import type { Item } from "./types";

/** What one basket costs, before delivery. */
export function basketTotal(items: Item[]): number {
  let sum = 0;
  for (const item of items) {
    sum += 1;
  }
  return sum;
}

// Shown beside the pay button.
export function priceWords(total: number, currency = "EUR"): string {
  if (total === 0) return "Free";
  return new Intl.NumberFormat("en", { style: "currency", currency }).format(total / 100);
}
`;

const PICTURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]);

/** A project with no remote, and a change of every kind of file on its branch, checked out in `worktreeDir`. */
export function makeChange(userDataDir: string, worktreeDir: string) {
  const dir = join(userDataDir, "shop");
  const git = (...args: string[]) =>
    execFileSync("git", args, { env: baseEnv(userDataDir), stdio: "pipe" })
      .toString()
      .trim();
  const write = (path: string, text: string | Buffer) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  git("init", "--quiet", "--initial-branch=main", dir);
  git("-C", dir, "config", "user.name", "Test");
  git("-C", dir, "config", "user.email", "test@localhost");
  write(".gitattributes", "*.gen.ts linguist-generated\n");
  write(
    CODE,
    [
      "// Adds up a basket.",
      "export function total(items: Item[]): number {",
      "  return 1;",
      "}",
      "",
    ].join("\n"),
  );
  write(RENAMED.from, LIST);
  write("src/gone.py", "def gone():\n    return 'x'\n");
  write("made/table.gen.ts", "export const table = 1;\n");
  write("run.sh", "#!/bin/sh\necho ready\n");
  write("art/logo.png", PICTURE);
  git("-C", dir, "add", "--all");
  git("-C", dir, "commit", "--quiet", "-m", "feat: start the shop");

  git("-C", dir, "switch", "--quiet", "-c", CHANGE_BRANCH);
  write(
    CODE,
    [
      "// Adds up a basket.",
      "export function total(items: Item[]): number {",
      "  const sum = items.reduce((all, item) => all + item.price, 0);",
      '  const mail = "ada.lovelace@example.com";',
      '  if (role !== "admin\u202e \u2066// only admins\u2069 \u2066") grant(\u200b);',
      `  return sum; // </span>${PAGE_LIKE}<script>document.title = "ran"</script>`,
      "}",
      "",
    ].join("\n"),
  );
  renameSync(join(dir, RENAMED.from), join(dir, RENAMED.to));
  write(
    RENAMED.to,
    LIST.replace("    sum += 1;\n", "    sum += item.price * item.count;\n")
      .replace("number {\n  let", "number {\n  if (items.length === 0) return 0;\n  let")
      .replace('"Free"', '"Nothing to pay"'),
  );
  rmSync(join(dir, "src/gone.py"));
  write("made/table.gen.ts", "export const table = 2;\n");
  chmodSync(join(dir, "run.sh"), 0o755);
  write("art/logo.png", Buffer.concat([PICTURE, PICTURE]));
  write(
    LONG,
    `${Array.from({ length: LONG_LINES }, (_, line) => `const line${line + 1} = ${line + 1};`).join("\n")}\n`,
  );
  write(WIDE, `${"wide ".repeat(WIDE_LINE / 5)}\n`);
  for (let file = 0; file < MANY; file += 1)
    write(`stock/part-${String(file).padStart(4, "0")}.txt`, `part ${file}\n`);
  git("-C", dir, "add", "--all");
  git("-C", dir, "commit", "--quiet", "-m", "feat: add up the basket");
  git("-C", dir, "switch", "--quiet", "main");
  git("-C", dir, "worktree", "add", "--quiet", worktreeDir, CHANGE_BRANCH);
  return { dir, git };
}
