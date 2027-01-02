import { expect, it } from "vitest";
import type { BrowserViewer } from "./browser/browserViews";
import { SomeoneHere } from "./someoneHere";

// Outside issue #2806: the window beside a command's first mate is at its
// computer; a window on another computer never is. Every combination runs.
it("is at home exactly while this computer's program or window says so", () => {
  const window = () => {
    let gone = () => {};
    const viewer: BrowserViewer = {
      show: () => {},
      onGone: (listener) => {
        gone = listener;
      },
    };
    return { viewer, leave: () => gone() };
  };
  type Says = (someone: SomeoneHere, from: ReturnType<typeof window>) => void;
  const here =
    (said: boolean): Says =>
    (someone, from) =>
      someone.here(from.viewer, said);
  const front =
    (said: boolean): Says =>
    (someone, from) =>
      someone.front(from.viewer, said);
  // What this computer's window said, and whether that puts someone at it.
  const beside: [string, Says[], boolean][] = [
    ["silent", [], false],
    ["here", [here(true)], true],
    ["not here", [here(false)], false],
    ["in front", [front(true)], true],
    ["not in front", [front(false)], false],
    ["in front but nobody", [front(true), here(false)], false],
    ["here then gone", [here(true), (_, from) => from.leave()], false],
  ];
  const elsewhere: [string, Says[]][] = [
    ["silent", []],
    ["here", [here(true)]],
    ["in front", [front(true)]],
  ];

  let cases = 0;
  for (const own of [undefined, false, true])
    for (const [besideName, besideSays, atWindow] of beside)
      for (const [elsewhereName, elsewhereSays] of elsewhere)
        for (const namedFirst of [true, false]) {
          const someone = new SomeoneHere();
          const local = window();
          const remote = window();
          if (own !== undefined) someone.own(own);
          if (namedFirst) someone.thisComputer(local.viewer);
          for (const say of elsewhereSays) say(someone, remote);
          for (const say of besideSays) say(someone, local);
          if (!namedFirst) someone.thisComputer(local.viewer);
          const label = JSON.stringify({ own, besideName, elsewhereName, namedFirst });
          expect(someone.atHome(), label).toBe(own === true || atWindow);
          cases += 1;
        }
  expect(cases).toBe(126);
});
