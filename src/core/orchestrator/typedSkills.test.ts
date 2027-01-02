import { describe, expect, it } from "vitest";
import { messageAuthority, NO_AUTHORITY } from "./turnSources";
import { captainTypedWords, withTypedSkills } from "./typedSkills";

// Intent: issue 1387. A task the first mate starts from the captain's
// message `/name ...` carries that skill; a name the captain never typed -
// the first mate's own words, a call's speech, words sent through their own
// command, a message taken back - carries nothing, so it never unlocks a
// skill kept for the user alone.

const ASK = "Use /deploy staging once the tests pass";
const intent = { goal: ASK, userWords: ASK };

describe("skills a started task carries (issue 1387)", () => {
  it("keeps a name the captain typed in the message box", () => {
    const typed = captainTypedWords(
      () => messageAuthority(["/deploy staging once the tests pass"]),
      [{ id: "turn-1" }],
      () => "/deploy staging once the tests pass",
    );
    expect(withTypedSkills(intent, typed).skills).toEqual([
      { name: "deploy", arguments: "staging once the tests pass" },
    ]);
  });

  it("keeps nothing the captain did not type", () => {
    const fromAgent = captainTypedWords(
      () => NO_AUTHORITY,
      [{ id: "turn-1" }],
      () => "/deploy",
    );
    expect(withTypedSkills(intent, fromAgent).skills).toBeUndefined();
    const spoken = captainTypedWords(
      () => messageAuthority(["deploy staging"], true),
      [{ id: "turn-1", spoken: true }],
      () => "/deploy staging",
    );
    expect(withTypedSkills(intent, spoken).skills).toBeUndefined();
    const takenBack = captainTypedWords(
      () => messageAuthority(["/deploy staging"]),
      [{ id: "turn-1", takenBackAt: 1_798_281_000_000 }],
      () => "/deploy staging",
    );
    expect(withTypedSkills(intent, takenBack).skills).toBeUndefined();
    // Words sent through the person's own command, which a script or an
    // agent may run, name no skill.
    const fromCommand = captainTypedWords(
      () => messageAuthority(["/deploy staging"]),
      [{ id: "turn-1", through: "command" }],
      () => "/deploy staging",
    );
    expect(withTypedSkills(intent, fromCommand).skills).toBeUndefined();
    const otherWords = captainTypedWords(
      () => messageAuthority(["ship it to staging"]),
      [{ id: "turn-1" }],
      () => "ship it to staging",
    );
    expect(withTypedSkills(intent, otherWords).skills).toBeUndefined();
  });
});
