import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * A person's own zsh in a pseudo-terminal, as iTerm runs a `.command` file
 * for Fill in iTerm (docs/required-actions.md, "Fill in iTerm"): the
 * filler's real-zsh test and the card journey both drive it.
 */

const PROMPT = "person@mac ~ %% ";
export const SHOWN_PROMPT = "person@mac ~ % ";
export const READ_BUFFER = "\x18\x02"; // Ctrl-X Ctrl-B, bound in the person's .zshrc below.
export const KILL_LINE = "\x15"; // Ctrl-U: zsh's emacs keymap clears the whole line.

/**
 * A person's own zsh setup, as real ones are: `.zshenv` moves ZDOTDIR to
 * ~/.config/zsh, where `.zshrc` sets options that change how code parses
 * and runs, aliases words a script might call, adds its own hooks, changes
 * folder, and binds the key that writes the buffer and the shell's state.
 */
export function personHome(
  root: string,
  /** More lines at the end of the person's `.zshrc`. */
  rc: string[] = [],
): { home: string; config: string; read: string } {
  const home = join(root, "home");
  const config = join(home, ".config", "zsh");
  mkdirSync(config, { recursive: true });
  const read = join(root, "buffer");
  writeFileSync(join(home, ".zshenv"), 'export ZDOTDIR="$HOME/.config/zsh"\n');
  writeFileSync(join(config, ".zprofile"), "export EDITOR=vim\n");
  writeFileSync(
    join(config, ".zshrc"),
    [
      `PROMPT='${PROMPT}'`,
      "setopt KSH_ARRAYS NO_UNSET SH_WORD_SPLIT RC_QUOTES NO_CLOBBER INTERACTIVE_COMMENTS",
      "alias mv='false' print='false' read='false' cd='false'",
      "precmd_functions+=(person_precmd)",
      "person_precmd() { person_last=$? }",
      "preexec_functions+=(person_preexec)",
      "person_preexec() { : }",
      "builtin cd /",
      // The buffer's file appears last and whole, by a rename: a driver that
      // hangs up once it appears must not cut a write short.
      "read_buffer() {",
      `  builtin print -r -- "$PWD" >| ${JSON.stringify(`${read}.pwd`)}`,
      `  builtin print -r -- "\${ZDOTDIR-unset}|\${HISTFILE-unset}|\${INFINITARY_FILL_HOME-unset}" >| ${JSON.stringify(`${read}.shell`)}`,
      `  builtin print -rn -- "$BUFFER" >| ${JSON.stringify(`${read}.tmp`)}`,
      `  \\command mv -f -- ${JSON.stringify(`${read}.tmp`)} ${JSON.stringify(read)}`,
      "}",
      "zle -N read_buffer",
      "bindkey -e",
      "bindkey '^X^B' read_buffer",
      ...rc,
      "",
    ].join("\n"),
  );
  writeFileSync(join(config, ".zlogin"), "person_login=1\n");
  return { home, config, read };
}

/**
 * The pseudo-terminal: runs the launcher under /bin/sh as iTerm runs a
 * `.command` file, then takes each step in turn - wait for the prompt's
 * `count`th showing or for a file, send keys, or hang up as a closed
 * window does - and waits for the shell to end.
 */
export const PTY_DRIVER = String.raw`
import json, os, pty, select, signal, sys, time
launcher, steps = sys.argv[1], json.loads(sys.argv[2])
pid, fd = pty.fork()
if pid == 0:
    os.execv("/bin/sh", ["/bin/sh", launcher])
seen = b""
def wait(done, limit=20):
    global seen
    end = time.time() + limit
    while time.time() < end:
        if done(): return True
        ready, _, _ = select.select([fd], [], [], 0.05)
        if ready:
            try: chunk = os.read(fd, 65536)
            except OSError: return done()
            if not chunk: return done()
            seen += chunk
    return done()
for step in steps:
    if "prompt" in step and not wait(lambda: seen.count(step["prompt"].encode()) >= step["count"]):
        sys.stderr.write("no prompt\n" + seen.decode("utf8", "replace")); sys.exit(3)
    if "file" in step and not wait(lambda: os.path.exists(step["file"])):
        sys.stderr.write("no file\n" + seen.decode("utf8", "replace")); sys.exit(4)
    if "send" in step: os.write(fd, step["send"].encode())
    if "hangup" in step: os.kill(pid, signal.SIGHUP)
wait(lambda: os.waitpid(pid, os.WNOHANG) != (0, 0), 10)
sys.stdout.write(seen.decode("utf8", "replace"))
`;

export type PtyStep =
  | { prompt: string; count: number }
  | { file: string }
  | { send: string }
  | { hangup: true };

/**
 * A stand-in for iTerm, handed to the opener: it runs the launcher it is
 * given in the pseudo-terminal, with a person's own zsh home, in the
 * background as iTerm's window outlives the open that started it.
 */
export function ptyITerm(
  root: string,
  steps: PtyStep[],
  /** Seconds before it starts the launcher, as a late "OK to run" does. */
  delay = 0,
): string {
  const { home } = personHome(root);
  const driver = join(root, "driver.py");
  writeFileSync(driver, PTY_DRIVER);
  const program = join(root, "iterm");
  writeFileSync(
    program,
    `#!/bin/sh\n( sleep ${delay}; env -u ZDOTDIR HOME='${home}' TERM=xterm-256color python3 -I '${driver}' "$1" '${JSON.stringify(steps)}' > /dev/null 2>&1 ) > /dev/null 2>&1 &\n`,
    { mode: 0o700 },
  );
  return program;
}
