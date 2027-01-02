import {
  type DiffLineAnnotation,
  FileDiff,
  type FileDiffMetadata,
  type FileDiffOptions,
  processFile,
  registerCustomLanguage,
  registerCustomTheme,
} from "@pierre/diffs";
import type { ChangeHunk } from "@shared/changeLines";
import { CHANGED_TINT } from "@shared/colorThemes";
import * as m from "@shared/i18n/messages.generated";
import { codeLanguageOf, LANGUAGES } from "./codeLanguages";

/**
 * How a change's lines are drawn (docs/card-authoring.md, "Reading a change's
 * lines"): Diffs lays them out, and everything it shows - type, grounds,
 * added and deleted tints, code colors, spacing - is this app's own tokens,
 * handed to it through its settings, so a theme recolors an open change as it
 * does any other surface. Its own themes, icons and words are never used.
 */

const CODE_THEME = "infinitary";

/** What each part of code takes, by the scopes its grammars name them. */
const CODE_COLORS = [
  { scope: ["comment", "punctuation.definition.comment", "string.comment"], color: "quiet" },
  {
    scope: [
      "keyword",
      "storage",
      "storage.type",
      "storage.modifier",
      "constant.language",
      "variable.language",
      "entity.name.tag",
      "markup.heading",
    ],
    color: "keyword",
  },
  {
    scope: [
      "entity.name.function",
      "support.function",
      "meta.function-call.generic",
      "entity.name.type",
      "entity.name.class",
      "entity.other.inherited-class",
      "support.type",
      "support.class",
      "entity.other.attribute-name",
      "meta.object-literal.key",
      "support.type.property-name",
      "markup.underline.link",
    ],
    color: "name",
  },
  {
    scope: [
      "string",
      "constant.numeric",
      "constant.character",
      "constant.other",
      "string.regexp",
      "markup.inline.raw",
    ],
    color: "value",
  },
  // Words a grammar files under the scopes above that read as plain text.
  {
    scope: [
      "keyword.operator",
      "punctuation",
      "meta.template.expression",
      "storage.type.function.arrow",
    ],
    color: undefined,
  },
] as const;

let ready = false;

/** Registers this app's theme and the languages it colors, once. */
function prepare(): void {
  if (ready) return;
  ready = true;
  registerCustomTheme(CODE_THEME, async () => ({
    name: CODE_THEME,
    type: "dark",
    colors: { "editor.foreground": "var(--fg-1)", "editor.background": "var(--bg-1)" },
    tokenColors: CODE_COLORS.map(({ scope, color }) => ({
      scope: [...scope],
      settings: { foreground: color ? `var(--code-${color})` : "var(--fg-1)" },
    })),
  }));
  for (const [name, load] of Object.entries(LANGUAGES)) registerCustomLanguage(name, load);
}

/** The color Diffs mixes into a changed line: 12% of it in Light, 20% in Dark, which `CHANGED_TINT` evens out. */
const lineTint = (state: string) =>
  `light-dark(var(${state}), color-mix(in lab, var(${state}) ${(CHANGED_TINT.line / 0.2) * 100}%, var(--bg-1)))`;
/** What lies under the words that changed in such a line. */
const wordTint = (state: string) =>
  `color-mix(in srgb, var(${state}) ${CHANGED_TINT.words * 100}%, transparent)`;

/** Diffs' settings, each one made of this app's tokens. */
export const DIFF_SETTINGS: Readonly<Record<string, string>> = {
  "--diffs-font-family": "var(--font-mono)",
  "--diffs-header-font-family": "var(--font-ui)",
  "--diffs-font-size": "var(--text-xs)",
  "--diffs-line-height": "1.6",
  "--diffs-tab-size": "4",
  "--diffs-gap-block": "0px",
  "--diffs-gap-inline": "var(--space-2)",
  "--diffs-gap-style": "0 solid transparent",
  "--diffs-light": "var(--fg-1)",
  "--diffs-dark": "var(--fg-1)",
  "--diffs-light-bg": "var(--bg-1)",
  "--diffs-dark-bg": "var(--bg-1)",
  "--diffs-bg-context-override": "var(--bg-1)",
  "--diffs-bg-context-gutter-override": "var(--bg-1)",
  "--diffs-bg-buffer-override": "var(--bg-1)",
  "--diffs-bg-separator-override": "var(--line-1)",
  "--diffs-bg-hover-override": "var(--fg-1)",
  "--diffs-fg-number-override": "var(--fg-3)",
  "--diffs-fg-number-addition-override": "var(--ok)",
  "--diffs-fg-number-deletion-override": "var(--danger)",
  "--diffs-addition-color-override": "var(--ok)",
  "--diffs-deletion-color-override": "var(--danger)",
  "--diffs-modified-color-override": "var(--accent)",
  "--diffs-bg-addition-override": lineTint("--ok"),
  "--diffs-bg-deletion-override": lineTint("--danger"),
  "--diffs-bg-addition-number-override": lineTint("--ok"),
  "--diffs-bg-deletion-number-override": lineTint("--danger"),
  "--diffs-bg-addition-emphasis-override": wordTint("--ok"),
  "--diffs-bg-deletion-emphasis-override": wordTint("--danger"),
  "--diffs-bg-selection-override": "var(--accent)",
  "--diffs-bg-selection-number-override": "var(--accent)",
};

/** Words under a line, about what it cannot show itself. */
type Note = { words: string };

const MARKS = { same: " ", added: "+", deleted: "-" } as const;

/**
 * A page of a file's lines as Diffs takes one: the patch it stands for, read
 * by Diffs' own parser. `notes` say under a line what was cut from it, or that
 * the file ends there with no line break.
 */
export function pageOfDiff(
  path: string,
  hunks: readonly ChangeHunk[],
): { diff: FileDiffMetadata; notes: DiffLineAnnotation<Note>[] } | undefined {
  const notes: DiffLineAnnotation<Note>[] = [];
  const rows: string[] = ["--- a/file", "+++ b/file"];
  for (const hunk of hunks) {
    let { before, after } = hunk;
    const start = rows.length;
    for (const line of hunk.lines) {
      rows.push(MARKS[line.kind] + line.text);
      const note = [
        ...(line.cut ? [m.uiChangeReaderCut({ count: line.cut })] : []),
        ...(line.last ? [m.uiChangeReaderNoLastBreak()] : []),
      ];
      if (note.length > 0)
        notes.push({
          ...(line.kind === "deleted"
            ? { side: "deletions", lineNumber: before }
            : { side: "additions", lineNumber: after }),
          metadata: { words: note.join(" ") },
        });
      if (line.kind !== "added") before += 1;
      if (line.kind !== "deleted") after += 1;
    }
    rows.splice(
      start,
      0,
      `@@ -${hunk.before},${before - hunk.before} +${hunk.after},${after - hunk.after} @@`,
    );
  }
  const diff = processFile(`${rows.join("\n")}\n`, { isGitDiff: false });
  if (!diff) return undefined;
  const [first] = diff.hunks;
  // A page goes on where the one before it ended, so it opens with no gap.
  if (first) first.collapsedBefore = 0;
  return {
    diff: { ...diff, name: path, lang: codeLanguageOf(path) as FileDiffMetadata["lang"] },
    notes,
  };
}

/** The signs stay for the eye alone: as plain generated text, TalkBack stops at each one as well as at its line. */
const SILENT_SIGNS = Object.entries({ addition: "+", deletion: "-" })
  .map(
    ([kind, sign]) =>
      `[data-line-type="change-${kind}"][data-line]::before { content: "${sign}" / ""; }`,
  )
  .join("\n");

/**
 * On iPhone and iPad a line's label stands on an empty element of its own. iOS gives a named line its own words as a
 * value too, hidden or not, and VoiceOver on iPad then says them twice. It lies behind the words, which a finger still
 * selects.
 */
const stopsBehind = () => CSS.supports("-webkit-touch-callout", "none");
const STOP_BEHIND = `
[data-line] { position: relative; isolation: isolate; }
[data-stop] { position: absolute; inset: 0; z-index: -1; }`;

/** What a changed line is, in words: its sign and tint say it only to the eye. */
function nameLines(container: HTMLElement, whole: boolean): void {
  const words: Record<string, string> = {
    "change-addition": m.uiChangeReaderAdded(),
    "change-deletion": m.uiChangeReaderDeleted(),
  };
  // The numbers stand in a column of their own, which a screen reader would read down before the first line.
  if (whole)
    for (const column of container.shadowRoot?.querySelectorAll("[data-gutter]") ?? [])
      column.setAttribute("aria-hidden", "true");
  const behind = whole && stopsBehind();
  for (const line of container.shadowRoot?.querySelectorAll<HTMLElement>("[data-line]") ?? []) {
    const word = words[line.dataset.lineType ?? ""];
    if (!whole) {
      if (!word) continue;
      line.setAttribute("role", "group");
      line.setAttribute("aria-label", word);
      continue;
    }
    const label = [line.dataset.line, word, line.textContent.trimEnd()].filter(Boolean).join(" ");
    for (const part of line.children) part.setAttribute("aria-hidden", "true");
    const stop = behind ? document.createElement("span") : line;
    // Safari's engine reads a "text" element as one; one that knows no such role takes the next.
    stop.setAttribute("role", "text group");
    stop.setAttribute("aria-label", label);
    if (stop === line) continue;
    stop.setAttribute("data-stop", "");
    line.querySelector(":scope > [data-stop]")?.remove();
    line.append(stop);
  }
}

/**
 * Draws one page of a file's lines into `into`, plain at once and colored as
 * its language's grammar arrives. Answers how to take it down. `whole` gives a
 * screen reader each line as one stop with its number, for a finger that would
 * else stop at every number and every colored word.
 */
export function drawDiffPage(
  into: HTMLElement,
  path: string,
  hunks: readonly ChangeHunk[],
  onRoot: (root: ShadowRoot) => () => void,
  whole = false,
): () => void {
  prepare();
  const page = pageOfDiff(path, hunks);
  if (!page) return () => {};
  let forget: (() => void) | undefined;
  const options: FileDiffOptions<Note, undefined> = {
    theme: CODE_THEME as never,
    preferredHighlighter: "shiki-js",
    diffStyle: "unified",
    overflow: "wrap",
    diffIndicators: "classic",
    hunkSeparators: "simple",
    disableFileHeader: true,
    // The home cuts each line and the note under it counts what is left; Diffs would cut it again, with its own button.
    tokenizeMaxLineLength: 0,
    ...(whole ? { unsafeCSS: SILENT_SIGNS + (stopsBehind() ? STOP_BEHIND : "") } : {}),
    renderAnnotation: ({ metadata }) => {
      const note = document.createElement("div");
      note.setAttribute("data-change-note", "");
      note.textContent = metadata.words;
      return note;
    },
    onPostRender: (container, _instance, phase) => {
      if (phase === "unmount") return;
      if (container.shadowRoot && !forget) forget = onRoot(container.shadowRoot);
      nameLines(container, whole);
    },
  };
  const drawing = new FileDiff<Note, undefined>(options);
  drawing.render({ fileDiff: page.diff, lineAnnotations: page.notes, containerWrapper: into });
  return () => {
    forget?.();
    drawing.cleanUp();
    into.replaceChildren();
  };
}
