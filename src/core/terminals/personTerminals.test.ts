import { expect, test } from "vitest";
import { PersonTerminals } from "./personTerminals";
import { Terminals } from "./terminals";

test("a command that ends while its name is read fails no read, so no key is dropped", async () => {
  // The system names the command once, then nothing: it ended between two asks.
  const names = ["sleep"];
  const terminals = new Terminals();
  const own = new PersonTerminals(terminals, {
    off: () => false,
    spawn: async () => ({
      onData: () => {},
      onExit: () => {},
      write: () => {},
      resize: () => {},
      pause: () => {},
      resume: () => {},
      kill: () => {},
      get process() {
        return names.shift() as string;
      },
    }),
  });
  const size = { cols: 80, rows: 16 };
  try {
    expect(await own.open({ run: "run", ...size })).toMatchObject({ opened: true });
    expect(await terminals.read({ run: "run", after: 0, waitMs: 0, ...size })).toMatchObject({
      state: "open",
    });
  } finally {
    own.dispose();
    terminals.dispose();
  }
});
