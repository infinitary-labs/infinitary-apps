import { describe, expect, it } from "vitest";
import { accountKeyOn, accountOnComputer } from "./accountKeys";

// A project's fixed account is sent to a computer as that computer names it
// (docs/subscriptions-tab.md, "A project's Account"), never as the home's key.
describe("the fixed account a computer is sent", () => {
  it("is the account's own id on the computer that holds it", () => {
    expect(accountOnComputer(accountKeyOn("mini", "acct_b"), "mini")).toBe("acct_b");
  });

  it("is empty on every other computer and when the home holds it, so nothing there matches", () => {
    expect(accountOnComputer(accountKeyOn("mini", "acct_b"), "studio")).toBe("");
    expect(accountOnComputer(accountKeyOn(null, "acct_b"), "mini")).toBe("");
  });
});
