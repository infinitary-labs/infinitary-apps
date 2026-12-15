import { plainProblem } from "@shared/plainProblem";
import { describe, expect, it } from "vitest";
import { namingAccount } from "./repoRegistry";

// Outside issue 585: a clone no account can read names the account it tried.
const ACCOUNT = { host: "github.com", login: "work-account" };
const NOT_FOUND = new Error(
  "remote: Repository not found.\nfatal: repository 'https://github.com/o/r.git/' not found",
);

describe("a clone refused as not found names the account it tried", () => {
  it("adds the account line to an HTTPS clone and plainProblem words it", () => {
    const named = namingAccount(NOT_FOUND, ACCOUNT, "https://github.com/o/r.git");
    expect(named).toBeInstanceOf(Error);
    expect((named as Error).message).toContain(
      "Infinitary tried as the account work-account on github.com.",
    );
    expect(plainProblem((named as Error).message)).toContain("work-account");
  });

  it("leaves an SSH clone alone, since it never used the app's account", () => {
    expect(namingAccount(NOT_FOUND, ACCOUNT, "git@github.com:o/r.git")).toBe(NOT_FOUND);
  });

  it("leaves any other failure alone", () => {
    const other = new Error("fatal: unable to access: Could not resolve host");
    expect(namingAccount(other, ACCOUNT, "https://github.com/o/r.git")).toBe(other);
  });
});
