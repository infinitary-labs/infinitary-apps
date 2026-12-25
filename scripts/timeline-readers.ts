import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import {
  FOLDING_KINDS,
  KEPT_KEYS,
  type LastingKind,
  NEWEST_KEYS,
} from "../src/core/storage/keptLines.ts";

/**
 * Every fact read back from a task's timeline is one a long timeline keeps
 * (docs/task-retention.md, "What is bounded"). Past the cap a line is folded
 * in the write that adds it, so a reader of a line that may fold works in
 * every short test and finds nothing on a long task.
 *
 * It reads each function in src/core that looks through a timeline
 * (`TIMELINE_READS`) or takes timeline events, and wants each key it takes
 * from an event's data on a list: `KEPT_KEYS` or `NEWEST_KEYS`, or
 * `LASTING_KEYS` below, which names what else keeps the line. It cannot tell
 * which kind a line is of: a listed key read off a kind that folds passes.
 */

const TIMELINE_READS = new Set(["timeline", "listFor", "eventsOfKinds", "listOfKinds"]);
/** The rule itself and the fold, which carries what its own row keeps. */
const FOLDS_THEM = new Set([
  "src/core/storage/keptLines.ts",
  "src/core/tasks/timelineCompaction.ts",
]);
const EVENT_TYPE = /\bTaskEvent\b/;

type Keeps =
  /** The key rides a line of this kind, and no line of the kind folds. */
  | LastingKind
  /** Its line is written with `journal: true`. */
  | "journal"
  /** Its line stopped or started the task (`STOP_LINE`), or says where the work came from. */
  | "stop"
  | "origin"
  /** It rides a line another key keeps. */
  | "beside"
  /** The fold's own row carries it. */
  | "compacted"
  /** Only a view of the history draws it: a folded line leaves the view with it. */
  | "drawn";

/** The keys read off lines that stay without their own entry in `keptLines.ts`, and what keeps each. */
export const LASTING_KEYS: Readonly<Record<string, Keeps>> = {
  action: "card_resolved",
  answers: "card_resolved",
  carried: "card_resolved",
  how: "card_resolved",
  askId: "ask",
  pictures: "ask",
  refused: "ask",
  body: "answered",
  cardId: "card_resolved",
  closingSentence: "status",
  reason: "status",
  status: "status",
  programStarted: "status",
  contexts: "briefed",
  effect: "interrupted",
  filesAt: "steered",
  inboxId: "steered",
  outcome: "steered",
  prompts: "steered",
  via: "steered",
  words: "steered",
  fromId: "unlinked",
  movedTo: "unlinked",
  type: "linked",
  parentId: "moved",
  workWait: "report",
  heavyRun: "journal",
  resultHandoff: "journal",
  specificationRevision: "journal",
  startedFromCard: "journal",
  roomRetry: "stop",
  startNotice: "stop",
  origin: "origin",
  run: "origin",
  closedAt: "beside",
  deviceId: "beside",
  ledger: "beside",
  leftovers: "beside",
  reviewLines: "beside",
  reviewSha: "beside",
  reviewTaskId: "beside",
  lastAt: "compacted",
  feedOnce: "drawn",
  observation: "drawn",
  said: "drawn",
  summary: "drawn",
};

const KEPT = new Set<string>([
  ...Object.values(KEPT_KEYS).flat(),
  ...Object.values(NEWEST_KEYS).flat(),
]);

function readsTimeline(node: ts.Node): boolean {
  if (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    TIMELINE_READS.has(node.expression.name.text)
  )
    return true;
  if (ts.isParameter(node) && node.type && EVENT_TYPE.test(node.type.getText())) return true;
  return ts.forEachChild(node, (child) => readsTimeline(child) || undefined) === true;
}

/** Whether an expression is an event's `data`, through casts and parentheses. */
function isData(node: ts.Expression): boolean {
  let read = node;
  while (ts.isParenthesizedExpression(read) || ts.isAsExpression(read) || ts.isNonNullExpression(read))
    read = read.expression;
  return ts.isPropertyAccessExpression(read) && read.name.text === "data";
}

/** The keys a node takes from an event's data: read, indexed by a constant, or named in a cast. */
function keysTaken(node: ts.Node, constants: ReadonlyMap<string, string>): string[] {
  if (ts.isPropertyAccessExpression(node) && isData(node.expression)) return [node.name.text];
  if (ts.isElementAccessExpression(node) && isData(node.expression)) {
    const index = node.argumentExpression;
    if (ts.isStringLiteralLike(index)) return [index.text];
    return [constants.get(index.getText()) ?? `[${index.getText()}]`];
  }
  if (!ts.isAsExpression(node) || !isData(node.expression)) return [];
  const types = ts.isUnionTypeNode(node.type) ? node.type.types : [node.type];
  return types.flatMap((type) =>
    ts.isTypeLiteralNode(type)
      ? type.members.flatMap((member) => (member.name ? [member.name.getText()] : []))
      : [],
  );
}

function isFunction(node: ts.Node): boolean {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node)
  );
}

/** Each key a file's timeline readers take from an event's data, with its line. */
export function keysRead(
  path: string,
  text: string,
  constants: ReadonlyMap<string, string> = new Map(),
): { key: string; at: string }[] {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const found: { key: string; at: string }[] = [];
  const collect = (node: ts.Node) => {
    for (const key of keysTaken(node, constants)) {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart());
      found.push({ key, at: `${path}:${line + 1}` });
    }
    ts.forEachChild(node, collect);
  };
  // The outermost function, so a predicate inside a reader is read with it.
  const find = (node: ts.Node) => {
    if (!isFunction(node)) ts.forEachChild(node, find);
    else if (readsTimeline(node)) collect(node);
  };
  find(source);
  return found;
}

/** What is wrong with these reads and the ledger, one line each. */
export function problems(
  reads: readonly { key: string; at: string }[],
  lasting: Readonly<Record<string, Keeps>> = LASTING_KEYS,
): string[] {
  const read = new Set(reads.map(({ key }) => key));
  return [
    ...reads
      .filter(({ key }) => !KEPT.has(key) && !Object.hasOwn(lasting, key))
      .map(
        ({ key, at }) =>
          `${at}: reads ${key} back from a timeline, and a long timeline may have folded its line. Name the key in KEPT_KEYS or NEWEST_KEYS (src/core/storage/keptLines.ts), or in LASTING_KEYS (scripts/timeline-readers.ts) when its line stays for another reason.`,
      ),
    ...Object.entries(lasting).flatMap(([key, keeps]) => [
      ...(read.has(key) ? [] : [`LASTING_KEYS names ${key}, which no timeline reader takes.`]),
      ...((FOLDING_KINDS as readonly string[]).includes(keeps) && keeps !== "compacted"
        ? [`LASTING_KEYS says ${keeps} keeps ${key}, and lines of that kind fold.`]
        : []),
    ]),
  ];
}

/** Each `const NAME = "text"` src/core exports, which readers index an event's data by. */
function exportedConstants(texts: Iterable<string>): Map<string, string> {
  const found = new Map<string, string>();
  for (const text of texts)
    for (const [, name = "", value = ""] of text.matchAll(/^export const (\w+) = "([^"]+)"/gm))
      found.set(name, value);
  return found;
}

/** Every timeline read of the app's own code. */
export function timelineReads(): { key: string; at: string }[] {
  const files = new Map(
    globSync("src/core/**/*.ts")
      .filter((path) => !/\.test\.|testSupport|fixture/i.test(path) && !FOLDS_THEM.has(path))
      .sort()
      .map((path) => [path, readFileSync(path, "utf8")] as const),
  );
  const constants = exportedConstants(files.values());
  return [...files].flatMap(([path, text]) => keysRead(path, text, constants));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const wrong = problems(timelineReads());
  for (const line of wrong) console.error(line);
  if (wrong.length) process.exitCode = 1;
  else console.log("timeline-readers: every fact read back from a timeline stays on a long one");
}
