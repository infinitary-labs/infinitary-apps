import { expect, it } from "vitest";
import { PersonTerminals } from "./personTerminals";
import type { PtyProcess } from "./pty";
import { Terminals } from "./terminals";

// Windows names no program in front of a terminal.
const windows = process.platform === "win32";

it.skipIf(windows)("reads on when nothing names the program in front any more", async () => {
  const terminals = new Terminals();
  const named = ["stty", undefined];
  const person = new PersonTerminals(terminals, {
    off: () => false,
    env: () => ({ SHELL: "/bin/sh", PATH: "/usr/bin:/bin" }),
    spawn: async () =>
      ({
        onData: (hear) => hear("harbour$ "),
        onExit: () => {},
        write: () => {},
        resize: () => {},
        pause: () => {},
        resume: () => {},
        kill: () => {},
        get process() {
          return named.shift();
        },
      }) as PtyProcess,
  });
  const size = { cols: 40, rows: 5 };
  expect(await person.open({ run: "run", ...size })).toMatchObject({ opened: true });
  const read = () => terminals.read({ run: "run", after: 0, waitMs: 0, ...size });
  expect(await read()).toMatchObject({ state: "open", data: "harbour$ ", running: "stty" });
  expect(await read()).not.toHaveProperty("running");
  person.dispose();
  terminals.dispose();
});
