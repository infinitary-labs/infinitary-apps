import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  KILL_LINE,
  PTY_DRIVER,
  type PtyStep,
  personHome,
  ptyITerm,
  READ_BUFFER,
  SHOWN_PROMPT,
} from "../../../tests/helpers/ptyZsh";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv } from "../hostEnv";
import { FILL_COMMAND, FILL_ZDOTDIR, type FillerWords, posixFiller, zshStartup } from "./filler";
import { runInTerminal } from "./opener";
import { command, random } from "./stepCommands.fixture";

// The captain's ask (a card button that opens iTerm and fills in the
// command) and its brief's rule (it prefills only and never runs the
// command); docs/required-actions.md, "Fill in iTerm". Each case runs the
// shipped launcher and startup files under the Mac's real /bin/zsh in a
// pseudo-terminal, as iTerm would, with a stand-in home holding the
// startup files a person's own setup has. A key bound in that setup reads
// the line editor's buffer back, so the test sees what waits at the prompt.

const WORDS: FillerWords = {
  from: "From your step: Rebuild this Mac's system",
  folderMissing: "That folder is not here, so nothing ran.",
  folderVersion: "That folder is at another version, so nothing ran. It is at:",
  folderEdits: "That folder has uncommitted edits, so nothing ran.",
  command: "The command, exactly as it will run:",
  press: "Press Return to run it, or close this window to cancel.",
  notRun: "You typed something before Return, so nothing ran.",
  exited: "Done. Exit status:",
  close: "Its result went to the step's card. Press Return to close this window.",
  filled:
    "The step's command is at the prompt below. Press Return to run it, or close this window to cancel.",
};

function fill(
  text: string,
  steps: (paths: { read: string; root: string }) => PtyStep[],
  extra: { folder?: string; version?: string; rc?: string[] } = {},
) {
  const root = scratchDir("infinitary-fill-");
  const dir = join(root, "step");
  mkdirSync(join(dir, FILL_ZDOTDIR), { recursive: true, mode: 0o700 });
  const { rc, ...where } = extra;
  const input = { dir, command: text, words: WORDS, ...where };
  writeFileSync(join(dir, FILL_COMMAND), text);
  for (const [name, body] of Object.entries(zshStartup(input)))
    writeFileSync(join(dir, FILL_ZDOTDIR, name), body);
  const launcher = join(dir, "step.command");
  writeFileSync(launcher, posixFiller(input), { mode: 0o700 });
  const { home, read } = personHome(root, rc);
  const driver = join(root, "driver.py");
  writeFileSync(driver, PTY_DRIVER);
  const env = hostEnv({
    HOME: home,
    TERM: "xterm-256color",
    ZDOTDIR: undefined,
    SHELL: "/bin/zsh",
  });
  const result = spawnSync(
    "python3",
    ["-I", driver, launcher, JSON.stringify(steps({ read, root }))],
    { env, encoding: "utf8", timeout: 60_000 },
  );
  const file = (name: string) =>
    existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : undefined;
  return {
    root,
    shown: result.stdout,
    failure: result.status === 0 ? "" : `${result.status} ${result.stderr}`,
    buffer: existsSync(read) ? readFileSync(read, "utf8") : undefined,
    pwd: existsSync(`${read}.pwd`) ? readFileSync(`${read}.pwd`, "utf8").trim() : undefined,
    shell: existsSync(`${read}.shell`) ? readFileSync(`${read}.shell`, "utf8").trim() : undefined,
    status: file("status"),
    running: file("running") !== undefined,
    home,
  };
}

/** Wait for the filled prompt, read its buffer, then hang up as a closed window. */
const readThenClose = ({ read }: { read: string }): PtyStep[] => [
  { prompt: SHOWN_PROMPT, count: 1 },
  { send: READ_BUFFER },
  { file: read },
  { hangup: true },
];

const SEED = 399;
const CASES = 24;

describe.runIf(process.platform === "darwin")("Fill in iTerm's shell", () => {
  it("fills in the command byte for byte at the person's own prompt and runs nothing", {
    timeout: 15_000,
  }, () => {
    const next = random(SEED);
    for (let index = 0; index < CASES; index++) {
      // Each command also leaves a mark, so anything it ran would show.
      const mark = join(scratchDir("infinitary-fill-mark-"), "ran");
      const text = `${command(next)}\ntouch ${mark}`;
      const label = `case ${index}: ${JSON.stringify(text)}`;
      const filled = fill(text, readThenClose);
      expect(filled.failure, label).toBe("");
      expect(filled.buffer, label).toBe(text);
      expect(existsSync(mark), label).toBe(false);
      expect(filled.running, label).toBe(false);
      expect(filled.status, label).toBeUndefined();
    }
  });

  it("keeps the person's own startup: their prompt, folder of startup files and history file", () => {
    const filled = fill("echo hi", readThenClose);
    expect(filled.failure).toBe("");
    expect(filled.shown).toContain(SHOWN_PROMPT);
    expect(filled.shown).toContain(WORDS.filled);
    const config = join(filled.home, ".config", "zsh");
    // ZDOTDIR as their .zshenv set it, /etc/zshrc's history file in that folder, no leftover of ours.
    expect(filled.shell).toBe(`${config}|${config}/.zsh_history|unset`);
  });

  it("runs the unedited line on Return in the step's folder and keeps its exit status", () => {
    const folder = scratchDir("infinitary-fill-folder-");
    const mark = join(scratchDir("infinitary-fill-mark-"), "ran");
    const filled = fill(
      `printf '%s' "$PWD" > ${mark}; (exit 3)`,
      ({ read }) => [
        { prompt: SHOWN_PROMPT, count: 1 },
        { send: READ_BUFFER },
        { file: read },
        { send: "\r" },
        { prompt: SHOWN_PROMPT, count: 2 },
        { send: "exit\r" },
      ],
      { folder },
    );
    expect(filled.failure).toBe("");
    expect(filled.pwd).toBe(folder);
    expect(readFileSync(mark, "utf8")).toBe(folder);
    expect(filled.running).toBe(true);
    // The later `exit` the person typed changes nothing: the hooks came out after the first word.
    expect(filled.status).toBe("ran 3\n");
  });

  it("counts a changed line as not the step's command", () => {
    const mark = join(scratchDir("infinitary-fill-mark-"), "ran");
    const filled = fill(`touch ${mark}`, () => [
      { prompt: SHOWN_PROMPT, count: 1 },
      { send: `${KILL_LINE}true\r` },
      { prompt: SHOWN_PROMPT, count: 2 },
      { send: "exit\r" },
    ]);
    expect(filled.failure).toBe("");
    expect(existsSync(mark)).toBe(false);
    expect(filled.running).toBe(false);
    expect(filled.status).toBe("not-run declined\n");
  });

  it("opens no prompt for a folder that is not there", () => {
    const filled = fill("echo hi", () => [{ send: "\r" }], {
      folder: join(scratchDir("infinitary-fill-folder-"), "gone"),
    });
    expect(filled.failure).toBe("");
    expect(filled.status).toBe("not-run folder-missing\n");
    expect(filled.shown).toContain(WORDS.folderMissing);
    expect(filled.shown).not.toContain(SHOWN_PROMPT);
  });

  it("counts a continuation line as not the step's command, even one that types the command", () => {
    const mark = join(scratchDir("infinitary-fill-mark-"), "ran");
    // The filled line becomes an unfinished `true ||`; the step's own text then goes in at the continuation prompt.
    const filled = fill(`touch ${mark}`, () => [
      { prompt: SHOWN_PROMPT, count: 1 },
      { send: `${KILL_LINE}true ||\r` },
      { prompt: "cmdor> ", count: 1 },
      { send: `touch ${mark}\r` },
      { prompt: SHOWN_PROMPT, count: 2 },
      { send: "exit\r" },
    ]);
    expect(filled.failure).toBe("");
    expect(filled.running).toBe(false);
    expect(filled.status).toBe("not-run declined\n");
  });

  it("keeps the exit status of a step's command that ends the shell itself", () => {
    const filled = fill("exit 3", () => [{ prompt: SHOWN_PROMPT, count: 1 }, { send: "\r" }]);
    expect(filled.failure).toBe("");
    expect(filled.running).toBe(true);
    expect(filled.status).toBe("ran 3\n");
  });

  it("writes no result for a window closed while the step's command runs", () => {
    const root = scratchDir("infinitary-fill-mark-");
    const started = join(root, "started");
    const filled = fill(`touch ${started}; sleep 30`, () => [
      { prompt: SHOWN_PROMPT, count: 1 },
      { send: "\r" },
      { file: started },
      { hangup: true },
    ]);
    expect(filled.failure).toBe("");
    expect(filled.running).toBe(true);
    expect(filled.status).toBeUndefined();
  });

  it("fills nothing when the person's startup leaves a step's folder it cannot go back to", () => {
    const folder = scratchDir("infinitary-fill-folder-");
    const filled = fill("echo hi", readThenClose, {
      folder,
      rc: [`\\command rmdir ${JSON.stringify(folder)}`],
    });
    expect(filled.failure).toBe("");
    expect(filled.buffer).toBe("");
    expect(filled.status).toBe("not-run folder-missing\n");
    expect(filled.shown).toContain(WORDS.folderMissing);
  });

  it("fills nothing when the person's startup leaves edits in a pinned folder", () => {
    const folder = scratchDir("infinitary-fill-folder-");
    const git = (...args: string[]) =>
      spawnSync("git", ["-C", folder, ...args], { encoding: "utf8", env: hostEnv() }).stdout.trim();
    git("init", "-q");
    writeFileSync(join(folder, "flake.nix"), "{}\n");
    git("add", "flake.nix");
    git("-c", "user.name=Step", "-c", "user.email=step@example.com", "commit", "-q", "-m", "flake");
    const version = git("rev-parse", "HEAD");
    const filled = fill("echo hi", readThenClose, {
      folder,
      version,
      rc: [`builtin print edit >| ${JSON.stringify(join(folder, "flake.nix"))}`],
    });
    expect(filled.failure).toBe("");
    expect(filled.buffer).toBe("");
    expect(filled.status).toBe("not-run folder-edits\n");
    expect(filled.shown).toContain(WORDS.folderEdits);
  });

  // The opener's own fill path, with a stand-in for iTerm that runs the
  // launcher it was handed in the pseudo-terminal, as iTerm runs it.
  const standInITerm = (steps: PtyStep[]) => ptyITerm(scratchDir("infinitary-fill-iterm-"), steps);
  const RUN = {
    runId: "run-1",
    task: "task-1",
    generation: 2,
    title: "Rebuild",
    fill: true as const,
  };

  it("hears the run the person started with Return, with its exit status", async () => {
    const mark = join(scratchDir("infinitary-fill-mark-"), "ran");
    const standIn = standInITerm([
      { prompt: SHOWN_PROMPT, count: 1 },
      { send: "\r" },
      { prompt: SHOWN_PROMPT, count: 2 },
      { hangup: true },
    ]);
    const result = await runInTerminal(
      { ...RUN, command: `touch ${mark}` },
      { platform: "darwin", standIn, pollMs: 50, waitMs: 30_000 },
    );
    expect(result).toEqual({ status: "ran", exit: 0, output: "" });
    expect(existsSync(mark)).toBe(true);
  });

  it("hears a window closed before Return as nothing run", async () => {
    const mark = join(scratchDir("infinitary-fill-mark-"), "ran");
    const standIn = standInITerm([{ prompt: SHOWN_PROMPT, count: 1 }, { hangup: true }]);
    const result = await runInTerminal(
      { ...RUN, command: `touch ${mark}` },
      { platform: "darwin", standIn, pollMs: 50, waitMs: 30_000 },
    );
    expect(result).toEqual({ status: "not-run", reason: "closed" });
    expect(existsSync(mark)).toBe(false);
  });
});
