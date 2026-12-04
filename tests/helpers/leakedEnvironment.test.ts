import { describe, expect, it } from "vitest";
import { leakedEnvironment } from "./leakedEnvironment";

describe("the environment leak check", () => {
  it("lets the SDK's import-time variable appear", () => {
    expect(
      leakedEnvironment({ A: "1" }, { A: "1", NoDefaultCurrentDirectoryInExePath: "1" }),
    ).toEqual([]);
  });

  it("still reports a variable a test added, changed or removed", () => {
    expect(leakedEnvironment({ A: "1", B: "1" }, { A: "2", C: "1" })).toEqual(["A", "B", "C"]);
  });

  it("reports a genuine leak beside the SDK's variable", () => {
    expect(
      leakedEnvironment({}, { NoDefaultCurrentDirectoryInExePath: "1", LEAKED_BY_A_TEST: "x" }),
    ).toEqual(["LEAKED_BY_A_TEST"]);
  });
});
