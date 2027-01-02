import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { appPathsFor } from "../../src/core/paths";
import { readFreezes } from "../helpers/freezeRecord";
import { holdFile } from "../helpers/heldFile";
import { waitForFirstmateIdle } from "./crew";
import { askFirstmate, yourBubble } from "./lastTurn";
import { type LaunchedApp, launchApp } from "./launch";
import { mainProcessSettled } from "./mainProcess";
import { REACT_PROMPT_MARKER, startMockProvider } from "./mockProvider";
import { promptInput } from "./prompt";
import { HELD_SAVE_ASK, sessionSaveHeld } from "./scenarios/sessionSaveHeld";
import { typeInto } from "./windowKeys";

/**
 * #3070: while other programs keep the disk busy, one save of an open
 * conversation can wait for seconds, and the whole app stopped with it. The
 * issue's own terms for the fix: the window goes on answering, the model is
 * asked only once the words are saved, and a quit loses none of them. A named
 * pipe in the first mate's session file's place holds its next save, so no
 * run needs a busy disk; the freeze recorder says what the main thread did.
 */

/** Long enough for a loaded runner to do everything the hold is there for. */
const HOLD_S = 20;
/** The quit's save is let go by nobody but this limit, long after a quit that waits for none is over. */
const QUIT_HOLD_S = 10;

async function send(page: Page, text: string): Promise<void> {
  const input = promptInput(page);
  await input.click();
  await input.fill(text);
  await input.press("Enter");
}

type Saved = { type: string; id: string; parentId?: string | null; message?: { role: string } };
const saved = (text: string) =>
  text
    .split("\n")
    .filter(Boolean)
    .map((line) => ({ line, entry: JSON.parse(line) as Saved }));

test("the window answers while the disk holds the first mate's save, and a quit then loses none of its words", async () => {
  test.setTimeout(180_000);
  const provider = await startMockProvider({ scenarios: [sessionSaveHeld] });
  const env = { INFINITARY_FREEZE_RECORDER: "1" };
  let app: LaunchedApp = await launchApp({ reuseMockProvider: provider, env });
  const { userDataDir, homeDir } = app;
  const paths = appPathsFor(userDataDir);
  const reached = (words: string) => provider.requestBodies().some((body) => body.includes(words));
  let putBack: (() => Promise<void>) | undefined;
  try {
    await askFirstmate(app.page, `${REACT_PROMPT_MARKER}: how is the footer going?`);
    const files = readdirSync(paths.firstmateSessionsDir, { recursive: true, encoding: "utf8" })
      .filter((name) => name.endsWith(".jsonl") && !name.endsWith(".served.jsonl"))
      .map((name) => join(paths.firstmateSessionsDir, name))
      .filter((file) => readFileSync(file, "utf8").includes("how is the footer going?"));
    expect(files, "the first mate's one conversation").toHaveLength(1);
    const file = files[0] as string;

    await test.step("a held save holds back its own turn and nothing else", async () => {
      const words = HELD_SAVE_ASK;
      const held = await holdFile(file, HOLD_S);
      putBack = held.putBack;
      const from = Date.now();
      await send(app.page, words);
      await expect(yourBubble(app.page)).toContainText(words, { timeout: 60_000 });
      const input = promptInput(app.page);
      await typeInto(input, "Then rebase the footer fix.", { delay: 20 });
      await expect(input).toHaveValue("Then rebase the footer fix.");
      await input.fill("");
      await mainProcessSettled(app.app);
      const asked = reached(words);
      const letGo = await held.letGo();
      await expect.poll(() => reached(words), { timeout: 60_000 }).toBe(true);
      // The recorder writes a stall down once it has ended.
      await mainProcessSettled(app.app);
      const stalls = readFreezes(paths.freezeRecordPath)
        .filter((stall) => "wallMs" in stall)
        .filter((stall) => Date.parse(stall.at) >= from);
      const longest = stalls.toSorted((a, b) => b.wallMs - a.wallMs)[0];
      console.log(
        `[held save] ${letGo}; ${stalls.length} stalls of the main thread since the hold began, the longest ${
          longest ? `${longest.wallMs} ms with ${longest.cpuMs} ms of its own work` : "none"
        }`,
      );
      expect(letGo, "the main thread went on while the save waited").toBe("let go");
      expect(asked, "the model is asked only once the words are saved").toBe(false);
      await expect.poll(held.text).toContain(words);
      // The model still has the turn, so nothing is saved while the file goes back.
      await held.putBack();
      putBack = undefined;
      await expect.poll(() => provider.heldThreadAnswers()).toBe(1);
      provider.releaseThreadAnswer();
      await waitForFirstmateIdle(app.page);
      await askFirstmate(app.page, `${REACT_PROMPT_MARKER}: and now?`, 60_000);
      const [, ...entries] = saved(readFileSync(file, "utf8")).map(({ entry }) => entry);
      expect(entries.map((entry) => entry.parentId)).toEqual([
        null,
        ...entries.slice(0, -1).map((entry) => entry.id),
      ]);
    });

    await test.step("a quit during a held save waits for it, and the next launch reads it", async () => {
      const words = "what did the last merge change?";
      const held = await holdFile(file, QUIT_HOLD_S);
      putBack = held.putBack;
      await send(app.page, `${REACT_PROMPT_MARKER}: ${words}`);
      await expect(yourBubble(app.page)).toContainText(words, { timeout: 60_000 });
      await mainProcessSettled(app.app);
      expect(await app.close(), "the quit ends by itself").toBe("quit");
      await expect.poll(held.text).toContain(words);
      await held.putBack();
      putBack = undefined;
      expect(
        saved(readFileSync(file, "utf8")).filter(
          ({ line, entry }) => entry.message?.role === "user" && line.includes(words),
        ),
      ).toHaveLength(1);

      app = await launchApp({ reuseMockProvider: provider, userDataDir, homeDir, env });
      await askFirstmate(app.page, `${REACT_PROMPT_MARKER}: hello after reopening`, 60_000);
      const last = provider
        .requestBodies()
        .findLast((body) => body.includes("hello after reopening"));
      expect(last).toContain(words);
    });
  } finally {
    await putBack?.();
    await app.close();
    await provider.close();
  }
});
