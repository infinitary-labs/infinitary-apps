import { changeFileLinesSchema } from "../../../src/shared/changeLines";
import { setCurrentLanguage } from "../../../src/shared/i18n/current";
import { textDirection } from "../../../src/shared/i18n/languages";
import * as m from "../../../src/shared/i18n/messages.generated";
import type { FrameTheme } from "../../../src/shared/plugins/frameDocument";
import changeReaderCss from "../../../src/renderer/src/cards/changeReader.css?raw";
import { DIFF_SETTINGS, drawDiffPage } from "../../../src/renderer/src/design/cards/diffLook";
import { goesOn, lastNumber } from "../../../src/renderer/src/design/cards/hunkPages";
import { frameStylesheet } from "../../../src/renderer/src/plugins/frames/frameStylesheet";
import { LinePages, type LinesView, type Standing } from "./linePages";
import { pageScheme } from "./pageScheme";
import { nativeAnswer } from "./nativeAnswer";
import { schemeSwitches } from "./schemeColors";
import { phoneTextRule } from "./textSize";
import { type PhoneColorTheme, phoneThemeRule } from "./themeRule";

/**
 * One file's added and deleted lines on a phone (docs/ios.md, "A change's lines"), drawn by the window's own Diffs look
 * (`diffLook.ts`) in this app's colors, code type and text size. The page runs only the app's own code, loads nothing and
 * asks native code for one thing: the next lines of the file it was opened on. Native code names the card, the version and
 * the file itself, so nothing here can ask for another. Every line is text, never markup.
 */
interface NativeLines { postMessage(value: unknown): Promise<unknown> }
type Look = { theme: FrameTheme; colorTheme?: PhoneColorTheme; textScale: number; language: string;
  /** The view around the page names the file already, so the page does not say it again. */
  titled?: boolean };
/** `words` say what the change did to the file besides its lines; `lines` is false for a file with none to show. */
type Opened = { file: number; path: string; words: string[]; lines: boolean };
declare global {
  interface Window { phoneChange: { look(look: Look): void; open(file: Opened): void } }
}

const native = (value: unknown) =>
  (window.webkit.messageHandlers as unknown as { cardHost: NativeLines }).cardHost.postMessage(value);

/** The app's own code size, 12 points at the phone's ordinary text size, where the factor is the phone's 17 over the Mac's 14. */
const CODE_SIZE = `calc(12px * 14 / 17 * var(--inf-text-scale))`;

/** The phone page's own fit: the lines fill the sheet native code draws, which scrolls them, and its buttons take a finger. */
const PAGE_STYLE = `
  :root, body { background: var(--bg-1); }
  body { padding: 0; }
  .change-sheet { max-width: none; overflow: visible; background: none; border-radius: 0; box-shadow: none; padding-bottom: env(safe-area-inset-bottom); }
  .change-sheet .change-page { --diffs-font-size: ${CODE_SIZE} !important; }
  .change-head { padding: var(--space-3) var(--space-4); border-bottom: 1px solid var(--line-1); }
  .change-head > * { display: block; }
  .change-head > * + * { margin-top: var(--space-1); }
  .change-head .change-path { font-size: ${CODE_SIZE}; color: var(--fg-1); }
  .change-head .change-name { white-space: normal; }
  .change-head .change-words { display: flex; font-size: ${CODE_SIZE}; }
  :root[data-titled] .change-path, :root[data-titled] .change-head:not(:has(.change-words)) { display: none; }
  .change-none { padding: var(--space-4); }
  .change-more { display: flex; justify-content: center; padding: var(--space-3) var(--space-4); }
  .change-standing { padding-block: var(--space-5); text-align: center; }
  .change-sheet button { min-height: 44px; padding-inline: var(--space-4); }
`;

const sheet = document.createElement("style");
document.head.append(sheet);
let close = () => {};

function element(tag: string, name: string, ...children: (Node | string)[]): HTMLElement {
  const made = document.createElement(tag);
  made.className = name;
  made.append(...children);
  return made;
}

/** A path as code, its folder quiet so the name reads first, left to right in every language. */
function pathOf(path: string): HTMLElement {
  const name = path.lastIndexOf("/") + 1;
  const shown = element("bdi", "change-path", element("span", "change-folder", path.slice(0, name)), element("span", "change-name", path.slice(name)));
  shown.dir = "ltr";
  return shown;
}

function wordsOf(standing: Standing): string {
  if (standing === "reading") return m.uiChangeReaderReading();
  if (standing === "large") return m.uiChangeReaderTooLarge();
  if (standing === "failed") return m.uiChangeReaderUnreachable();
  return standing.computer
    ? m.uiChangeReaderOutOfReach({ computer: standing.computer })
    : m.uiChangeReaderUnreadable();
}

function button(words: string, press: () => void): HTMLButtonElement {
  const made = document.createElement("button");
  made.type = "button";
  made.textContent = words;
  made.onclick = press;
  return made;
}

function open(file: Opened) {
  close();
  const region = element("section", "change-sheet change-lines");
  region.setAttribute("aria-label", file.path);
  const head = element("div", "change-head", pathOf(file.path));
  if (file.words.length > 0) head.append(element("span", "change-words", ...file.words.map((words) => element("span", "", words))));
  const pages = element("div", "change-pages");
  const foot = element("div", "change-foot");
  region.append(head, pages, foot);
  document.body.replaceChildren(region);
  scrollTo(0, 0);
  const drawn: (() => void)[] = [];

  const show = (view: LinesView) => {
    // A page drawn stays drawn: only the newest joins at the end.
    for (let place = drawn.length; place < view.pages.length; place += 1) {
      const hunks = view.pages[place]!;
      const into = element("div", "change-page");
      into.dir = "ltr";
      for (const [name, value] of Object.entries(DIFF_SETTINGS)) into.style.setProperty(name, value);
      if (place > 0 && !goesOn(view.pages[place - 1], hunks)) into.setAttribute("data-apart", "");
      pages.append(into);
      drawn.push(drawDiffPage(into, file.path, hunks, () => () => {}, true));
    }
    const digits = `${String(lastNumber(view.pages)).length}ch`;
    for (const page of pages.children) (page as HTMLElement).style.setProperty("--diffs-min-number-column-width", digits);

    const { standing } = view;
    if (standing !== null) {
      const state = element("div", "change-standing", element("p", "", wordsOf(standing)));
      state.setAttribute("role", "status");
      // A file too large to read stays too large however often it is asked.
      if (standing !== "reading" && standing !== "large") state.append(button(m.uiChangeReaderTryAgain(), () => void lines.read()));
      foot.replaceChildren(state);
    } else if (view.next !== null) foot.replaceChildren(element("div", "change-more", button(m.uiChangeReaderShowMore(), () => void lines.read())));
    else if (view.pages.every((page) => page.length === 0)) foot.replaceChildren(element("p", "change-none", m.uiChangeReaderNoLines()));
    else foot.replaceChildren();
  };

  const lines = new LinePages(async (from) => changeFileLinesSchema.parse(await nativeAnswer(native({ type: "lines", file: file.file, from }))), show);
  close = () => {
    lines.close();
    for (const takeDown of drawn) takeDown();
  };
  if (file.lines) void lines.read();
  else show({ pages: [], next: null, standing: null });
  void native({ type: "opened", file: file.file }).catch(() => {});
}

window.phoneChange = {
  // Every color and size is a token, so a new look redraws nothing and keeps the reader's place.
  look({ theme, colorTheme, textScale, language, titled }) {
    setCurrentLanguage(language);
    const root = document.documentElement;
    root.lang = language;
    root.dir = textDirection(language);
    root.dataset.theme = theme;
    root.toggleAttribute("data-titled", titled === true);
    pageScheme(theme);
    sheet.textContent = `${frameStylesheet()}${changeReaderCss}${phoneTextRule(textScale)}${PAGE_STYLE}${phoneThemeRule(theme, colorTheme)}:root { ${schemeSwitches(theme)} }`;
  },
  open,
};
