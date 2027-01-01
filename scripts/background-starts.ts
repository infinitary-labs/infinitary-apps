/**
 * Refuses work the core starts without waiting outside its one owner
 * (`src/core/background.ts`, docs/background-work.md): a bare `void call()`,
 * or a promise chain nobody takes, whose end nothing can wait for.
 *
 *   node scripts/background-starts.ts          exits 1 naming each new one
 *   node scripts/background-starts.ts --list   the old ones left, by file
 *
 * The old ones left are the list, and it only shrinks: a change may hold no
 * start its base does not. They are read from the base's code instead of a
 * committed list, which reads out of step once main or a batch neighbor
 * splits a file (INF-16913, `fileProblems` in `main-thread-waits.ts`). Each
 * is known by what it calls, so one moved to another file adds none, and a
 * new one never takes the place of one that went.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { baseRef } from "./check-changed.ts";
import { foundAtBase } from "./main-thread-waits.ts";

const ROOT = "src/core";
const OWNER = "src/core/background.ts";
const CHAINS = new Set(["then", "catch", "finally"]);

export type Start = { path: string; line: number; call: string };

export const readsFile = (path: string): boolean =>
  path.startsWith(`${ROOT}/`) &&
  path !== OWNER &&
  /\.tsx?$/.test(path) &&
  !/\.(test|fixture)\.tsx?$|TestKit\.ts$/.test(path);

/** What a start calls, without the arguments, which may hold any amount of code. */
function calls(node: ts.Expression): string {
  if (ts.isCallExpression(node)) return `${calls(node.expression)}()`;
  if (ts.isPropertyAccessExpression(node))
    return `${calls(node.expression)}${node.questionDotToken ? "?" : ""}.${node.name.text}`;
  if (ts.isParenthesizedExpression(node)) return calls(node.expression);
  if (ts.isIdentifier(node)) return node.text;
  if (node.kind === ts.SyntaxKind.ThisKeyword) return "this";
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return "(a function)";
  if (ts.isNewExpression(node)) return `new ${calls(node.expression)}()`;
  return node.getText().replace(/\s+/g, " ");
}

export function startsIn(path: string, text: string): Start[] {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const starts: Start[] = [];
  const add = (node: ts.Node, started: ts.Expression) =>
    starts.push({
      path,
      line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
      call: calls(started),
    });
  const visit = (node: ts.Node): void => {
    if (ts.isVoidExpression(node)) {
      let of: ts.Expression = node.expression;
      while (ts.isParenthesizedExpression(of)) of = of.expression;
      // `void (await call())` waited already, and `void 0` starts nothing.
      if (!ts.isAwaitExpression(of) && !ts.isLiteralExpression(of)) add(node, of);
    } else if (
      ts.isExpressionStatement(node) &&
      ts.isCallExpression(node.expression) &&
      ts.isPropertyAccessExpression(node.expression.expression) &&
      CHAINS.has(node.expression.expression.name.text)
    ) {
      add(node, node.expression);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return starts;
}

/** The starts here that `base` does not hold, each known by what it calls. */
export function startProblems(starts: readonly Start[], base: readonly Start[]): string[] {
  const left = new Map<string, number>();
  for (const { call } of base) left.set(call, (left.get(call) ?? 0) + 1);
  const at = ({ path, call }: Start) => `${path} ${call}`;
  const held = new Set(base.map(at));
  // Those in a file that already held the call take the base's places first, so the new one is named.
  const inPlaceFirst = [
    ...starts.filter((start) => held.has(at(start))),
    ...starts.filter((start) => !held.has(at(start))),
  ];
  return inPlaceFirst.flatMap((start) => {
    const places = left.get(start.call) ?? 0;
    left.set(start.call, places - 1);
    if (places > 0) return [];
    return [
      `${start.path}:${start.line}: ${start.call} starts work nothing can wait for; start it with background.start("what-it-does", ...), or with runsWithTheApp("what-it-does", ...) when it is meant to run as long as the app (docs/background-work.md)`,
    ];
  });
}

function main(): number {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const starts = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ROOT],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  )
    .split("\0")
    .filter((path) => readsFile(path) && existsSync(join(root, path)))
    .flatMap((path) => startsIn(path, readFileSync(join(root, path), "utf8")));
  const files = new Map<string, number>();
  for (const { path } of starts) files.set(path, (files.get(path) ?? 0) + 1);
  if (process.argv.includes("--list")) {
    for (const [path, count] of [...files].sort()) console.log(`${count}\t${path}`);
    return 0;
  }
  const base = foundAtBase(root, process.env.CHANGE_BASE || baseRef(root), starts, {
    roots: [ROOT],
    reads: readsFile,
    scan: startsIn,
  });
  const problems = startProblems(starts, base);
  for (const problem of problems) console.error(problem);
  if (problems.length) {
    console.error(`background starts: ${problems.length} problem(s)`);
    return 1;
  }
  console.log(
    `background starts: ${starts.length} left outside the owner in ${files.size} files, ${base.length} at the base`,
  );
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = main();
