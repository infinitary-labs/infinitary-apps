import { afterEach, describe, expect, it } from "vitest";
import { configureMachineNames, parseMachineNames, shownMachineName } from "./machineNames";

/**
 * A name a person chose to show for a computer (docs/devices.md, "A name for
 * a computer"): opt in only, so with nothing set every name is the one
 * Infinitary shows today, character for character.
 */

/** Names as macOS and Windows give them: a curly quote, a space, capitals, an emoji. */
const TODAY = ["Kun’s Mac mini", "MacBook Pro", "studio", "DESKTOP-4F2K1", "Ana’s 💻", "Computer"];

afterEach(() => configureMachineNames(undefined));

describe("the name shown for a computer", () => {
  it("is the name shown today, character for character, until a person sets one", () => {
    for (const name of TODAY) expect(shownMachineName(name)).toBe(name);
    // Setting nothing, or an empty list, is no setting.
    configureMachineNames(undefined);
    for (const name of TODAY) expect(shownMachineName(name)).toBe(name);
    configureMachineNames(new Map());
    for (const name of TODAY) expect(shownMachineName(name)).toBe(name);
  });

  it("shows the chosen name for the computer it was set for, and every other name as before", () => {
    configureMachineNames(new Map([["Kun’s Mac mini", "mini.tail1234"]]));
    expect(shownMachineName("Kun’s Mac mini")).toBe("mini.tail1234");
    for (const name of TODAY.filter((each) => each !== "Kun’s Mac mini")) {
      expect(shownMachineName(name)).toBe(name);
    }
    // Only the name shown today, written the same way: a likeness is another computer.
    expect(shownMachineName("kun’s mac mini")).toBe("kun’s mac mini");
    expect(shownMachineName("Kun's Mac mini")).toBe("Kun's Mac mini");
    expect(shownMachineName("Kun’s Mac mini ")).toBe("Kun’s Mac mini ");
  });

  it("goes back to the names shown today once the setting is cleared", () => {
    configureMachineNames(new Map([["MacBook Pro", "laptop"]]));
    expect(shownMachineName("MacBook Pro")).toBe("laptop");
    configureMachineNames(undefined);
    expect(shownMachineName("MacBook Pro")).toBe("MacBook Pro");
  });
});

describe("the names a settings file sets", () => {
  it("reads each computer's name and the name to show for it", () => {
    expect(
      parseMachineNames({ "Kun’s Mac mini": "mini.tail1234", "MacBook Pro": "  laptop  " }),
    ).toEqual({
      ok: true,
      names: new Map([
        ["Kun’s Mac mini", "mini.tail1234"],
        ["MacBook Pro", "laptop"],
      ]),
    });
    // None set is no setting, and a file may say so.
    expect(parseMachineNames({})).toEqual({ ok: true, names: new Map() });
  });

  it("says why it cannot use one, so a mistake never renames a computer by guessing", () => {
    const reasons = Object.fromEntries(
      Object.entries({
        "a list": ["mini"],
        "a string": "mini",
        "text for a computer": { "Mac mini": 7 },
        "a name with nothing in it": { "Mac mini": "   " },
        "a computer with no name": { "  ": "mini" },
        "a name too long": { "Mac mini": "m".repeat(65) },
        "a name with a control character": { "Mac mini": "mini\u0007" },
        "a name with a direction mark": { "Mac mini": "mini‮" },
        "two computers shown the same": { "Mac mini": "Tailnet", "MacBook Pro": "tailnet" },
        "one computer named twice": { "Mac mini": "mini", " Mac mini": "other" },
      }).map(([label, value]) => {
        const reading = parseMachineNames(value);
        return [label, reading.ok ? "used" : reading.reason];
      }),
    );
    expect(reasons).toEqual({
      "a list": '"machineNames" must be an object of names, such as { "Mac mini": "mini" }',
      "a string": '"machineNames" must be an object of names, such as { "Mac mini": "mini" }',
      "text for a computer": '"machineNames" must show "Mac mini" as text',
      "a name with nothing in it": '"machineNames" shows "Mac mini" as nothing',
      "a computer with no name": '"machineNames" names a computer with no name',
      "a name too long": '"machineNames" shows "Mac mini" as a name over 64 characters',
      "a name with a control character":
        '"machineNames" shows "Mac mini" as a name with a character that is not text',
      "a name with a direction mark":
        '"machineNames" shows "Mac mini" as a name with a character that is not text',
      "two computers shown the same": '"machineNames" shows two computers as "tailnet"',
      "one computer named twice": '"machineNames" names "Mac mini" twice',
    });
  });
});
