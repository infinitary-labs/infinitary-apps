import { CHANGE_LINE_LENGTH, type ChangedFile, type ChangeHunk } from "@shared/changeLines";
import { CHANGED_TINT } from "@shared/colorThemes";
import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { readChangeLook } from "../helpers/changedLineLook";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { answerStack, bodyDrawn, cardFactsFrame, inFrameTitled, stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * A merge card's line count opens its change (docs/card-authoring.md, "Reading a change's lines"):
 * the files, then one file's lines, by keys alone, in the app's own type and colors, with private
 * details hidden. What the home answers is `changeReads.test.ts`'s; the whole path from a real
 * change is the journey `change-reader.spec.ts`'s.
 */

const TITLE = "The meter test reads after the write";
const FIRST = "a".repeat(40);
const SECOND = "b".repeat(40);

const file = (path: string, more: Partial<ChangedFile> = {}): ChangedFile => ({
  path,
  change: "changed",
  kind: "text",
  added: 1,
  deleted: 1,
  generated: false,
  ...more,
});
const FILES = [
  file("art/logo.png", {
    kind: "picture",
    added: 0,
    deleted: 0,
    sizeBefore: 3005,
    sizeAfter: 9005,
  }),
  file("run.sh", { added: 0, deleted: 0, runs: true }),
  file("src/total.ts", { from: "src/sum.ts", change: "renamed", added: 2 }),
  file("made/table.ts", { generated: true }),
];
/** A line as long as the home sends one, which says how much more it had. */
const CUT_LINE = "  <h1>not a page</h1>".padEnd(CHANGE_LINE_LENGTH, " and more");
const HUNKS: ChangeHunk[] = [
  {
    before: 8,
    after: 8,
    lines: [
      { kind: "same", text: "export function total() {" },
      { kind: "deleted", text: "  return 1;" },
      // i18n-exempt: code
      { kind: "added", text: '  const mail = "ada.lovelace@example.com"; // written by hand' },
      { kind: "added", text: CUT_LINE, cut: 1200 },
      { kind: "same", text: "}", last: true },
    ],
  },
  { before: 40, after: 41, lines: [{ kind: "same", text: "const last = 1;" }] },
];

const reader = () => document.querySelector<HTMLElement>("[data-change-reader]");
const inReader = (selector: string) => reader()?.querySelector<HTMLElement>(selector) ?? null;
const heading = () => inReader("[data-change-name]")?.textContent;
const focused = () => document.activeElement;
const drawn = () =>
  reader()?.querySelector("[data-change-lines] diffs-container")?.shadowRoot ?? null;
const lineOf = (words: string) =>
  [...(drawn()?.querySelectorAll<HTMLElement>("[data-line]") ?? [])].find((line) =>
    line.textContent?.includes(words),
  );
const FACTS = `${TITLE} facts`;
/** Whether the count is a control; it runs inside the card's own frame. */
const countDrawn = () => document.querySelector('[data-fact="lines"] button') !== null;

async function openCount(): Promise<void> {
  await expect.poll(() => inFrameTitled(FACTS, countDrawn)).toBe(true);
  cardFactsFrame(TITLE)?.focus();
  await inFrameTitled(FACTS, () =>
    document.querySelector<HTMLElement>('[data-fact="lines"] button')?.focus(),
  );
  await userEvent.keyboard("{Enter}");
  await expect.poll(reader).not.toBeNull();
}

test("the line count opens the change's files, then a file's lines, by keys alone and in the app's own look", async () => {
  const home = subscribed(
    await seededHome({ title: TITLE, merge: "Merge", lines: { added: 30, deleted: 2 } }),
  );
  const bridge = fakeBridge(home);
  answerStack(bridge, home);
  let refuse = false;
  bridge.answer("inf:keyboard:offer", { ok: true });
  bridge.answer("inf:cards:change-files", (_card, version) => {
    if (refuse) return { state: "unavailable", computer: "Studio" };
    return version === SECOND
      ? { state: "ready", version: SECOND, files: [file("src/newer.ts")] }
      : { state: "ready", version: FIRST, newer: SECOND, files: FILES };
  });
  bridge.answer("inf:cards:change-lines", (_card, _version, _file, from) =>
    from === 0
      ? { state: "ready", hunks: HUNKS, next: 6 }
      : {
          state: "ready",
          hunks: [{ before: 41, after: 42, lines: [{ kind: "added", text: "the second page" }] }],
          next: null,
        },
  );
  await openSize();
  await openWindow(bridge);
  await bodyDrawn(TITLE);
  await stageAtRest();

  // Section: on the card the count is the strip's own quiet reference, whole, not a button's box.
  await expect.poll(() => inFrameTitled(FACTS, countDrawn)).toBe(true);
  const [count, beside] = await inFrameTitled(FACTS, () => {
    const button = document.querySelector('[data-fact="lines"] button') as HTMLElement;
    return [button, button.parentElement as HTMLElement].map((element) => {
      const { fontFamily, fontSize, fontWeight, color, borderTopWidth, backgroundColor } =
        getComputedStyle(element);
      return { fontFamily, fontSize, fontWeight, color, borderTopWidth, backgroundColor };
    });
  });
  expect(count).toEqual(beside);
  expect(count?.fontFamily).toContain("JetBrains Mono");
  const [needs, has] = await inFrameTitled(FACTS, () => {
    const words = document.querySelector('[data-fact="lines"] button > span') as HTMLElement;
    return [words.scrollWidth, words.clientWidth];
  });
  expect(has).toBeGreaterThan(0);
  expect(needs).toBe(has);

  // Section: the focus ring around the count shows whole, where the strip's edge cuts its padding.
  cardFactsFrame(TITLE)?.focus();
  const ring = await inFrameTitled(FACTS, () => {
    const button = document.querySelector('[data-fact="lines"] button') as HTMLElement;
    button.focus();
    const box = button.getBoundingClientRect();
    const drawn = getComputedStyle(button, "::after");
    return {
      shadow: drawn.boxShadow,
      top: box.top + Number.parseFloat(drawn.top),
      left: box.left + Number.parseFloat(drawn.left),
      below: innerHeight - box.bottom + Number.parseFloat(drawn.bottom),
      after: innerWidth - box.right + Number.parseFloat(drawn.right),
    };
  });
  expect(ring.shadow).toContain("inset");
  for (const room of [ring.top, ring.left, ring.below, ring.after])
    expect(room).toBeGreaterThanOrEqual(0);

  // Section: Enter on the count opens the list, its first file ready for the next key.
  await openCount();
  await expect.poll(() => focused()?.getAttribute("data-change-at")).toBe("0");
  expect(heading()).toBe(TITLE);
  expect(inReader("[data-change-size]")?.textContent).toContain("+3");
  const words = [...(reader()?.querySelectorAll("[data-change-files] li") ?? [])].map(
    (row) => row.textContent ?? "",
  );
  expect(words[0]).toContain(m.uiChangeReaderKindPictureChanged());
  expect(words[0]).toMatch(/3\s?KB → 9\s?KB/);
  expect(words[1]).toContain(m.uiChangeReaderRuns());
  expect(words[2]).toContain(m.uiChangeReaderRenamed({ path: "src/sum.ts" }));
  expect(words).toHaveLength(3);

  // Section: generated files wait in one closed group at the end.
  await userEvent.keyboard("{End}{Enter}");
  await expect.poll(() => inReader("[data-change-generated]")?.textContent).toContain("table.ts");
  await userEvent.keyboard("{Enter}{ArrowUp}{Enter}");

  // Section: a file's lines, each named added or deleted, its two pages in order.
  await expect
    .poll(() => lineOf("not a page")?.getAttribute("aria-label"))
    .toBe(m.uiChangeReaderAdded());
  expect(heading()).toBe("src/total.ts");
  expect(lineOf("return 1")?.getAttribute("aria-label")).toBe(m.uiChangeReaderDeleted());
  expect(drawn()?.querySelector("h1")).toBeNull();
  // The home's cut is the only one: the whole line it sent is drawn, with no button of Diffs' in it.
  expect(lineOf("not a page")?.textContent?.trimEnd()).toBe(CUT_LINE.trimEnd());
  expect(drawn()?.querySelectorAll("button")).toHaveLength(0);
  const notes = () =>
    [...(reader()?.querySelectorAll("[data-change-note]") ?? [])].map((note) => note.textContent);
  expect(notes()).toEqual([m.uiChangeReaderCut({ count: 1200 }), m.uiChangeReaderNoLastBreak()]);
  await userEvent.click(page.getByRole("button", { name: m.uiChangeReaderShowMore() }));
  await expect
    .poll(() => reader()?.querySelectorAll("[data-change-lines] diffs-container").length)
    .toBe(2);
  // Each page once, whatever StrictMode asked twice as it mounted.
  expect([
    ...new Set(
      bridge.requests("inf:cards:change-lines").map((request) => request.slice(1).join(" ")),
    ),
  ]).toEqual([`${FIRST} 2 0`, `${FIRST} 2 6`]);

  // Section: type, grounds and colors are the app's own, in Dark and then in Light.
  const look = () => readChangeLook(CHANGED_TINT);
  const itsOwn = async () => {
    await expect.poll(() => look().drawn).toEqual(look().own);
    expect(look().read.lines).toBeGreaterThan(2);
    expect(look().read.words).toBeGreaterThan(0);
    await expect.poll(() => look().least).toBeGreaterThanOrEqual(4.5);
  };
  await itsOwn();
  const dark = look().drawn;
  const was = document.documentElement.dataset.theme;
  document.documentElement.dataset.theme = "light";
  await itsOwn();
  expect(look().drawn["added line"]).not.toBe(dark["added line"]);
  if (was === undefined) delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = was;

  // Section: an email in code is hidden as it is anywhere else in the window.
  const hidden = () =>
    [...(CSS.highlights.get("inf-private") ?? [])].map((range) => (range as Range).toString());
  await expect.poll(() => hidden().join("")).toContain("ada.lovelace@example.com");

  // Section: the arrows move between files, and Esc returns to the card with its count in focus.
  await userEvent.keyboard("{ArrowLeft}");
  await expect.poll(heading).toBe("run.sh");
  expect(inReader(".change-none")?.textContent).toBe(m.uiChangeReaderNoLines());
  await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
  await expect.poll(heading).toBe("art/logo.png");
  await userEvent.click(page.getByRole("button", { name: m.uiChangeReaderAllFiles() }));
  await expect.poll(() => focused()?.getAttribute("data-change-at")).toBe("0");

  // Section: it stays on the version it opened until the newer one is asked for.
  expect(inReader("[data-change-newer]")?.textContent).toContain(m.uiChangeReaderNewer());
  await userEvent.click(page.getByRole("button", { name: m.uiChangeReaderReadNewer() }));
  await expect.poll(() => inReader("[data-change-files]")?.textContent).toContain("newer.ts");
  expect(inReader("[data-change-newer]")).toBeNull();
  await userEvent.keyboard("{Escape}");
  await expect.poll(reader).toBeNull();
  await expect.poll(focused).toBe(cardFactsFrame(TITLE));

  // Section: a change on a computer out of reach names it and can be tried again.
  refuse = true;
  await openCount();
  await expect
    .poll(() => inReader("[data-change-state]")?.textContent)
    .toContain(m.uiChangeReaderOutOfReach({ computer: "Studio" }));
  refuse = false;
  await userEvent.click(page.getByRole("button", { name: m.uiChangeReaderTryAgain() }));
  await expect.poll(() => inReader("[data-change-files]")?.textContent).toContain("total.ts");
  await userEvent.keyboard("{Escape}");
  await expect.poll(reader).toBeNull();
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
