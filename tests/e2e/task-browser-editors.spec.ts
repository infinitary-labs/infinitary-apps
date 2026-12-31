import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import type { TaskBrowsers } from "../../src/core/browser/taskBrowsers";
import { scratchDir } from "../helpers/scratchDirs";
import { browserProbe } from "./browserProbe";
import {
  type EditorPlace,
  editorPlaces,
  framedEditor,
  pageOfEditors,
  readEditors,
} from "./editorPlaces";
import { launchApp } from "./launch";
import { closeSite } from "./taskBrowser";

/**
 * Whatever a person can type in on a page has a line of its own with a ref in
 * the outline, and filling that ref puts the text there
 * (docs/task-browser.md, "What a crewmate reads"), for every pairing of a way
 * a page lets a person type and a place it puts that in (`editorPlaces`).
 * INF-24855: Microsoft Q&A's comment box, an editable part with no role, had
 * none. The engine says what takes typing and builds its accessibility tree by
 * rules of its own, a new version's included, so the engine answers every
 * pairing here; what each line reads is `taskBrowsers.editors.test.ts`'s,
 * over a recorded page.
 */

/** Pairs one page shows, so no one read of it is long. */
const ON_A_PAGE = 120;
/** The most fields one fill takes. */
const IN_A_FILL = 50;

/** A line of the outline that a person could type into, for one of the page's pairs. */
const TYPED_IN =
  /^ *(?:editable text|textbox|searchbox|spinbutton|combobox) "Box (\d+)" \[(g\d+:e\d+)\]/gm;

type Round = { read: string; filled: ReturnType<typeof readEditors>; readBack: string };

test("whatever takes typing has a ref that fills it, before the captain holds the page and once they hand it back", async ({
  browserName,
}, info) => {
  void browserName;
  test.setTimeout(240_000);
  const dir = scratchDir("infinitary-editors-");
  const bundle = await browserProbe(dir);
  const all = editorPlaces();
  const pages = Array.from({ length: Math.ceil(all.length / ON_A_PAGE) }, (_, page) =>
    all.slice(page * ON_A_PAGE, (page + 1) * ON_A_PAGE),
  );
  const site = createServer((request, response) => {
    const url = request.url ?? "";
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(
      url.startsWith("/framed")
        ? framedEditor(url)
        : pageOfEditors(pages[Number(url.slice(1))] ?? [], elsewhere),
    );
  });
  await new Promise<void>((done) => site.listen(0, "127.0.0.1", done));
  const { port } = site.address() as AddressInfo;
  const siteUrl = `http://127.0.0.1:${port}/`;
  const elsewhere = `http://localhost:${port}/framed`;
  const launched = await launchApp();

  /** One page read, filled by each ref it gives and read again, in two rounds with a handback between. */
  const fillByRefs = (page: number, typed: readonly (readonly [at: number, text: string])[][]) =>
    launched.app.evaluate(
      async ({ app, webContents }, input) => {
        const { createRequire } = process.getBuiltinModule("node:module");
        const require = createRequire(`${app.getAppPath()}/package.json`);
        const { TaskBrowsers, createTaskBrowserHost } = require(input.bundle);
        const browsers: TaskBrowsers = new TaskBrowsers({
          host: createTaskBrowserHost(),
          evidenceDir: () => input.dir,
        });
        try {
          const crewmate = browsers.forTask("editors");
          // A page reaches another server on this computer only once the crewmate opened it.
          await crewmate.navigate({ url: input.elsewhere });
          await crewmate.navigate({ url: input.url });
          const shown = webContents.getAllWebContents().find((each) => each.getURL() === input.url);
          const onPage = async (): Promise<Round["filled"]> => {
            const documents = shown?.mainFrame.framesInSubtree ?? [];
            const each = documents.map((frame) => frame.executeJavaScript(input.readEditors));
            return (await Promise.all(each as Promise<Round["filled"]>[])).flat();
          };
          const read = async () => (await crewmate.inspect({ full: true })).text;
          const found = await onPage();
          const rounds: Round[] = [];
          for (const texts of input.typed) {
            if (rounds.length > 0) {
              const handle = { session: browsers.session, generation: 1 };
              await browsers.takeControl("editors", handle);
              const returned = await browsers.returnControl("editors", handle);
              if (!returned.ok) throw new Error("The page was not handed back.");
            }
            const outline = await read();
            const named = [...outline.matchAll(new RegExp(input.typedIn, "gm"))];
            const refs = new Map(named.map((match) => [Number(match[1]), match[2] as string]));
            const fields = texts.flatMap(([at, text]) => {
              const ref = refs.get(at);
              return ref ? [{ ref, text }] : [];
            });
            for (let from = 0; from < fields.length; from += input.inAFill) {
              const some = fields.slice(from, from + input.inAFill);
              await crewmate.act({ action: "fill", fields: some });
            }
            rounds.push({ read: outline, filled: await onPage(), readBack: await read() });
          }
          return { found, rounds };
        } finally {
          browsers.closeAll();
        }
      },
      {
        bundle,
        dir,
        url: `${siteUrl}${page}`,
        elsewhere: `${elsewhere}?`,
        typedIn: TYPED_IN.source,
        typed,
        inAFill: IN_A_FILL,
        readEditors: `(${readEditors.toString()})()`,
      },
    );

  const wrong: string[] = [];
  const untyped = new Set<string>();
  const say = ({ kind, place, held }: EditorPlace, what: string) =>
    wrong.push(`${kind} in ${place}, ${held ? "filled" : "empty"}: ${what}`);
  try {
    for (const [page, pairs] of pages.entries()) {
      // No text here is part of another, or of what a page holds at first.
      const typed = [70_000, 80_000].map((from) =>
        pairs.map(({ at }) => [at, `${from + at}`] as const),
      );
      const { found, rounds } = await fillByRefs(page, typed);
      expect(found).toHaveLength(pairs.length);
      const takes = new Map(found.map(({ at, takesTyping }) => [at, takesTyping]));
      for (const [round, { read, filled, readBack }] of rounds.entries()) {
        const when = round === 0 ? "before" : "handed back";
        writeFileSync(info.outputPath(`${page}-${when}.txt`), read);
        const text = new Map(filled.map((each) => [each.at, each.text]));
        const lines = [...read.matchAll(TYPED_IN)].map((match) => Number(match[1]));
        for (const pair of pairs) {
          const { at, held } = pair;
          const own = lines.filter((line) => line === at).length;
          // The captain may have typed any text a handed-back page holds; a password never reads.
          const others = [held, `${70_000 + at}`].filter(Boolean);
          if (round > 0 && others.some((other) => read.includes(other)))
            say(pair, `${when}, its text reads out`);
          if (!takes.get(at) && own === 0) {
            untyped.add(`${pair.kind} in ${pair.place}`);
            continue;
          }
          const wanted = `${(round === 0 ? 70_000 : 80_000) + at}`;
          if (own !== 1) say(pair, `${when}, ${own} lines with a ref`);
          if (text.get(at) !== wanted) say(pair, `${when}, filled reads ${text.get(at)}`);
          if (pair.kind !== "a password input" && !readBack.includes(wanted))
            say(pair, `${when}, the text just filled does not read back`);
        }
      }
    }
  } finally {
    await launched.close();
    await closeSite(site);
  }
  expect(wrong).toEqual([]);
  // Part of an editor is written in through the editor, unless it is a field of its own by its role.
  expect([...untyped].filter((pair) => !pair.endsWith("in an editor"))).toEqual([]);
});
