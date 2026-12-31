import { z } from "zod";

/**
 * A Claude sign-in email the home knows, on its own computer or one that runs
 * work, with the name a panel, a card and the published views call its
 * account ("Account 3"). The home lays the list on each quota reading it
 * keeps (`QuotaSnapshotView.panelSignInNames`, `panelSignInNames` in
 * src/core/quota/panelAccountLabels.ts).
 */
export const panelSignInNameSchema = z.object({
  signIn: z.string().min(1),
  name: z.string().min(1),
});
export type PanelSignInName = z.infer<typeof panelSignInNameSchema>;

/**
 * The last argument of a read a panel or a card makes (`inf:feed:recent`,
 * `inf:tasks:detail`): the home answers it with each Claude sign-in email
 * written as its account's name (`panelNamed`), as the published views do.
 * The app's own Activity and task record read without it, and keep the email.
 */
export const panelReadSchema = z.object({ panel: z.literal(true) });
export type PanelRead = z.infer<typeof panelReadSchema>;

const ADDRESS_BEFORE = "(?<![\\w.%+-])";
const ADDRESS_AFTER = "(?![\\w%+-]|\\.\\w)";

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Writes each sign-in a line holds as its account's name. A sign-in counts
 * only whole: inside a longer address ("jsam@example.com" holding
 * "sam@example.com", or "sam@example.com.au") it is someone else's, and is
 * left as written. Of two sign-ins that start at one place the longer wins,
 * and letter case is ignored, as an address's is.
 */
export function panelNamer(names: readonly PanelSignInName[]): (text: string) => string {
  const byAddress = new Map<string, string>();
  for (const { signIn, name } of names) {
    const address = signIn.toLowerCase();
    if (!byAddress.has(address)) byAddress.set(address, name);
  }
  if (byAddress.size === 0) return (text) => text;
  const alternatives = [...byAddress.keys()].sort((a, b) => b.length - a.length).map(escaped);
  const pattern = new RegExp(
    `${ADDRESS_BEFORE}(?:${alternatives.join("|")})${ADDRESS_AFTER}`,
    "gi",
  );
  return (text) => text.replace(pattern, (found) => byAddress.get(found.toLowerCase()) ?? found);
}

const PANEL_NAMED_YIELD_EVERY = 256;

type WalkFrame =
  | {
      kind: "array";
      source: unknown[];
      copy: unknown[] | undefined;
      index: number;
    }
  | {
      kind: "object";
      source: Record<string, unknown>;
      keys: string[];
      copy: Record<string, unknown> | undefined;
      index: number;
    };

function makeFrame(node: object): WalkFrame {
  if (Array.isArray(node)) return { kind: "array", source: node, copy: undefined, index: 0 };
  const source = node as Record<string, unknown>;
  return { kind: "object", source, keys: Object.keys(source), copy: undefined, index: 0 };
}

function applyChild(parent: WalkFrame, next: unknown): void {
  if (parent.kind === "array") {
    const i = parent.index;
    const held = parent.source[i];
    if (parent.copy) {
      parent.copy[i] = next;
    } else if (next !== held) {
      parent.copy = parent.source.slice(0, i);
      parent.copy.push(next);
    }
    parent.index = i + 1;
    return;
  }
  const i = parent.index;
  const key = parent.keys[i]!;
  const held = parent.source[key];
  if (parent.copy) {
    parent.copy[key] = next;
  } else if (next !== held) {
    const copy: Record<string, unknown> = {};
    for (let j = 0; j < i; j += 1) {
      const prior = parent.keys[j]!;
      copy[prior] = parent.source[prior];
    }
    copy[key] = next;
    parent.copy = copy;
  }
  parent.index = i + 1;
}

/**
 * Copy-on-write traversal of `value` that names every Claude sign-in email
 * through `panelNamer`, yielding periodically so large reads can share the
 * main thread's turn budget via `inTurns`. Unchanged objects and arrays keep
 * their original references.
 */
export function* panelNamedParts<T>(
  value: T,
  names: readonly PanelSignInName[],
): Generator<void, T, void> {
  if (names.length === 0) return value;
  const name = panelNamer(names);
  if (typeof value === "string") return (value.includes("@") ? name(value) : value) as T;
  if (value === null || typeof value !== "object") return value;

  const stack: WalkFrame[] = [makeFrame(value)];
  let steps = 0;
  while (stack.length > 0) {
    const frame = stack[stack.length - 1]!;
    if (frame.kind === "array") {
      if (frame.index < frame.source.length) {
        if (++steps >= PANEL_NAMED_YIELD_EVERY) {
          steps = 0;
          yield;
        }
        const held = frame.source[frame.index];
        if (typeof held === "string") {
          applyChild(frame, held.includes("@") ? name(held) : held);
        } else if (held !== null && typeof held === "object") {
          stack.push(makeFrame(held));
        } else {
          if (frame.copy) frame.copy[frame.index] = held;
          frame.index += 1;
        }
        continue;
      }
    } else if (frame.index < frame.keys.length) {
      if (++steps >= PANEL_NAMED_YIELD_EVERY) {
        steps = 0;
        yield;
      }
      const key = frame.keys[frame.index]!;
      const held = frame.source[key];
      if (typeof held === "string") {
        applyChild(frame, held.includes("@") ? name(held) : held);
      } else if (held !== null && typeof held === "object") {
        stack.push(makeFrame(held));
      } else {
        if (frame.copy) frame.copy[key] = held;
        frame.index += 1;
      }
      continue;
    }

    stack.pop();
    const result = frame.copy ?? frame.source;
    if (stack.length === 0) return result as T;
    applyChild(stack[stack.length - 1]!, result);
  }
  return value;
}

/**
 * A read's answer as a panel or a card is handed it: every string in it, at
 * any depth, named by `panelNamer`. A saved fact's fills (`said`) are named
 * with its English, since a reader words the line from them; keys are kept.
 */
export function panelNamed<T>(value: T, names: readonly PanelSignInName[]): T {
  if (names.length === 0) return value;
  const parts = panelNamedParts(value, names);
  for (;;) {
    const part = parts.next();
    if (part.done) return part.value;
  }
}
