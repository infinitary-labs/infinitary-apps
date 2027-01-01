import type { HomeAtAnswer, HomeAtOptions } from "@shared/homeAt";
import type { JoinAtAnswer } from "@shared/joinByAddress";
import type { SetUpRun } from "@shared/setUpRun";
import { type SetUpEngine, SetUpRuns } from "../../src/main/setUpRun";
import type { Answers, FakeBridge } from "./bridge";

/**
 * The setup of a first mate on another computer as the shell runs it
 * (docs/first-launch.md, "Setting it up from here"): the shell's own run
 * (`src/main/setUpRun.ts`) behind the window's channels, over a sign-in
 * whose every answer the test gives. `asked` is what the run asked of it.
 */
export function setUpRunStandIn(engine: {
  homeAt: (address: string, options: HomeAtOptions) => Promise<HomeAtAnswer>;
  ask: () => Promise<JoinAtAnswer>;
  join: SetUpEngine["join"];
}) {
  const asked = {
    homeAt: [] as [string, HomeAtOptions][],
    cancelled: [] as string[],
    joinAt: [] as string[],
    joins: 0,
  };
  const ready: SetUpRun[] = [];
  let bridge: FakeBridge | null = null;
  // A computer out of reach holds each dial until it gives up, past the time the run keeps trying.
  let dialed = 0;
  const runs = new SetUpRuns({
    engine: () => ({
      homeAt: (address, options) => {
        asked.homeAt.push([address, options]);
        return engine.homeAt(address, options);
      },
      cancelHomeAt: (address) => asked.cancelled.push(address),
      ask: (address) => {
        asked.joinAt.push(address);
        return engine.ask();
      },
      join: () => {
        asked.joins += 1;
        dialed += 60_000;
        return engine.join();
      },
    }),
    nameOfHome: () => null,
    changed: (run) => bridge?.push("inf:devices:set-up", run),
    ready: (run) => ready.push(run),
    focused: () => true,
    now: () => Date.now() + dialed,
  });
  const answers: Answers = {
    "inf:devices:set-up-run": () => runs.read(),
    "inf:devices:set-up-do": (ask) => ({ ok: runs.ask(ask) }),
  };
  return {
    asked,
    runs,
    /** Each first mate the shell would notify of, as no window drew its setup. */
    ready,
    answers,
    /** Its progress is drawn in this bridge's window. */
    drawsIn: (drawn: FakeBridge) => {
      bridge = drawn;
    },
  };
}
