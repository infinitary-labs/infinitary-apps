import { execFileSync } from "node:child_process";
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { holderRecordSchema, SERVICE_HOLDERS } from "../../src/core/terminals/holder/holderLine";
import { shownEntry } from "../e2e/stack";
import { pressKey, typeInto } from "../e2e/windowKeys";
import { type InstalledApp, installedExecutable, launchInstalled } from "./installedApp";
import { updateItself } from "./ownUpdate";
import { alive, openFromDevices, part } from "./stepInCard";

const SIZE = { cols: 80, rows: 16 };

const keep = (name: string, text: string) => {
  const evidence = process.env.INFINITARY_INSTALLED_EVIDENCE;
  if (!evidence) return;
  mkdirSync(evidence, { recursive: true });
  writeFileSync(join(evidence, name), text);
};

/** The app's own process, which is not always the one launched: an AppImage that unpacks itself runs the app as its child. */
export function ownProcess({ userDataDir }: InstalledApp): number {
  // Chromium's lock on the folder names its holder, as `<computer>-<process>`.
  return Number(/-(\d+)$/.exec(readlinkSync(join(userDataDir, "SingletonLock")))?.[1]);
}

/** The programs holding a data folder's terminals, by their records (docs/terminals.md, "The holder"). */
export function terminalHolders(dataDir: string) {
  const folder = join(dataDir, SERVICE_HOLDERS);
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => name.endsWith(".json"))
    .map((name) => ({
      id: name.slice(0, -".json".length),
      ...holderRecordSchema.parse(JSON.parse(readFileSync(join(folder, name), "utf8"))),
    }));
}

/**
 * Everything a terminal kept, read on to its end as a window that just came reads it: one answer
 * stops where the terminal took another size.
 */
export function keptText(page: Page, run: string): Promise<string> {
  return page.evaluate(
    async (ask) => {
      let text = "";
      for (let after = 0; ; ) {
        const read = await window.infinitary.terminal.read({ ...ask, after });
        if (!("data" in read) || (!read.data && read.to === after)) return text;
        text += read.data;
        after = read.to;
      }
    },
    { run, waitMs: 0, ...SIZE },
  );
}

/** The numbers the shell's loop printed, in order. */
export async function countedLines(page: Page, run: string): Promise<number[]> {
  return [...(await keptText(page, run)).matchAll(/line-(\d+)/g)].map(([, number]) =>
    Number(number),
  );
}

/** Every number once and in order, with more coming than `seen`: the same loop still runs. */
export async function countsOn(page: Page, run: string, seen: number): Promise<number[]> {
  await expect
    .poll(async () => (await countedLines(page, run)).length, { timeout: 60_000 })
    .toBeGreaterThan(seen);
  const lines = await countedLines(page, run);
  expect(lines).toEqual(lines.map((_, at) => at + 1));
  return lines;
}

/**
 * Ends the shell's loop with Ctrl-C and waits until nothing more is printed: a console drops what
 * is typed in the same moment.
 */
export async function interrupt(page: Page, run: string): Promise<void> {
  await page.evaluate((typed) => window.infinitary.terminal.type(typed), { run, data: "\u0003" });
  const still = async () => {
    const before = await keptText(page, run);
    await page.waitForTimeout(1500);
    return (await keptText(page, run)) === before;
  };
  await expect.poll(still, { timeout: 30_000 }).toBe(true);
}

/**
 * Puts a fresh copy of the installed app's files where they stand, as an
 * update does, and says what it replaced; undefined where nobody here may.
 */
function replaceFiles(program: string): string | undefined {
  const bundle = /^.*?\.app(?=\/)/.exec(program)?.[0];
  const image = installedExecutable();
  const at = bundle ?? (image.endsWith(".AppImage") ? image : dirname(program));
  const script = 'cp -a "$1" "$1.new" && mv "$1" "$1.old" && mv "$1.new" "$1" && rm -rf "$1.old"';
  const words = ["/bin/sh", "-c", script, "sh", at];
  const mine = () => {
    try {
      accessSync(dirname(at), constants.W_OK);
      return process.getuid?.() === 0 || statSync(at).uid === process.getuid?.();
    } catch {
      return false;
    }
  };
  if (mine()) execFileSync(words[0] as string, words.slice(1), { stdio: "ignore" });
  else {
    try {
      execFileSync("sudo", ["-n", ...words], { stdio: "ignore" });
    } catch {
      return undefined;
    }
  }
  return at;
}

/** Which sign-in session the system keeps the holder in, in the system's own words. */
function sessionOf({ pid }: { pid: number }): string {
  if (process.platform === "linux") return readFileSync(`/proc/${pid}/cgroup`, "utf8");
  const gui = execFileSync("/bin/launchctl", ["print", `gui/${process.getuid?.()}`], {
    encoding: "utf8",
  });
  return gui
    .split("\n")
    .filter((line) => line.trim().startsWith(`${pid} `))
    .join("\n");
}

/**
 * A command in a terminal of the person's own runs on while the installed app ends, its files are
 * replaced, where the check can by the app's own update, and it starts again (docs/terminals.md, "The holder"): the same shell, each line once,
 * taking keys, with a new terminal beside it. Quitting then ends both, and what held them.
 */
export async function terminalOutlivesInstalledApp(): Promise<void> {
  const first = await launchInstalled();
  let app = first;
  try {
    let run = "";
    let lines = 0;
    await part(first.page, "a command starts in a terminal of one's own", async () => {
      const shown = await openFromDevices(first.page);
      await typeInto(
        shown.getByRole("textbox"),
        "echo shell-$$; n=0; while :; do n=$((n+1)); echo line-$n; sleep 0.2; done",
      );
      await first.page.keyboard.press("Enter");
      const { terminals } = await first.page.evaluate(() => window.infinitary.terminal.list());
      expect(terminals).toHaveLength(1);
      run = terminals[0]?.run ?? "";
      lines = (await countsOn(first.page, run, 3)).length;
    });
    const held = terminalHolders(first.userDataDir);
    expect(held).toHaveLength(1);
    const [holder] = held as [(typeof held)[0]];
    const service = ownProcess(first);
    expect(holder.pid).not.toBe(service);
    const session = sessionOf(holder);
    if (process.platform === "darwin") expect(session).toContain(".terminals.");

    const program =
      process.platform === "linux" ? readlinkSync(`/proc/${service}/exe`) : installedExecutable();
    const keys = process.env.INFINITARY_INSTALLED_UPDATE_KEYS;
    let replaced: string | undefined;
    if (keys) {
      await updateItself(first, service, keys);
      replaced = "by the app's own update";
    } else {
      process.kill(service, "SIGKILL");
      await expect.poll(() => alive(service), { timeout: 30_000 }).toBe(false);
      replaced = replaceFiles(program);
      if (!replaced)
        console.warn("Nobody here may replace the installed files: the app only started again.");
    }
    expect(alive(holder.pid)).toBe(true);

    app = await launchInstalled({ again: first });
    await part(app.page, "it runs on in the app that came back", async () => {
      // Devices brings back the one still running there; + opens another beside it.
      await openFromDevices(app.page);
      const { terminals } = await app.page.evaluate(() => window.infinitary.terminal.list());
      expect(terminals.map((each) => each.run)).toEqual([run]);
      await pressKey(app.page.locator("[data-terminal-new]"), "Enter");
      const places = app.page.locator("[data-terminal-places]");
      await expect(places.locator('[role="option"][aria-selected="true"]')).toBeVisible();
      await pressKey(places.locator("[data-terminal-places-keys]"), "Enter");
      await expect(shownEntry(app.page).getByRole("tab")).toHaveCount(2);
      const shown = app.page.locator('[data-terminal-shown][data-terminal-state="open"]');
      await expect(shown).toBeVisible({ timeout: 30_000 });
      await typeInto(shown.getByRole("textbox"), "echo new-$((40+2))");
      await app.page.keyboard.press("Enter");
      await expect(shown.locator("[data-terminal-rows]")).toContainText("new-42", {
        timeout: 30_000,
      });
      const after = await countsOn(app.page, run, lines + 10);
      await interrupt(app.page, run);
      await app.page.evaluate((typed) => window.infinitary.terminal.type(typed), {
        run,
        data: "echo took-$((40+2))-$$\r",
      });
      const text = () => keptText(app.page, run);
      await expect.poll(text, { timeout: 30_000 }).toMatch(/took-42-\d+/);
      const shell = /shell-(\d+)/.exec(await text())?.[1];
      expect(/took-42-(\d+)/.exec(await text())?.[1]).toBe(shell);
      keep(
        "terminal-through-update.json",
        JSON.stringify(
          {
            system: process.platform,
            replaced,
            shell,
            holder: holder.pid,
            before: lines,
            after: after.length,
            session,
          },
          null,
          2,
        ),
      );
    });
    const all = terminalHolders(first.userDataDir).map(({ pid }) => pid);
    process.kill(ownProcess(app), "SIGTERM");
    for (const pid of all) await expect.poll(() => alive(pid), { timeout: 30_000 }).toBe(false);
    expect(terminalHolders(first.userDataDir)).toEqual([]);
  } finally {
    if (app !== first) await app.close();
    await first.close();
  }
}
