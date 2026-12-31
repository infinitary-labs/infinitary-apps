import { describe, expect, it } from "vitest";
import { chainedReads } from "./chainedReads";

// Reported: on a computer that runs work, a Claude model's refusal read joined
// a read already in flight and got its cached answer, so the account stayed held.
describe("chainedReads", () => {
  const setup = () => {
    const started: string[] = [];
    const gates: (() => void)[] = [];
    const read = (reason: string) => {
      started.push(reason);
      return new Promise<string>((resolve) => gates.push(() => resolve(reason)));
    };
    const reads = chainedReads(read);
    return { reads, started, gates };
  };

  it("reads a refusal after the read in flight, once per reason", async () => {
    const { reads, started, gates } = setup();
    const pushed = reads("pushed");
    const refusal = reads("refusal:acct_claude");
    expect(reads("refusal:acct_claude")).toBe(refusal);
    expect(started).toEqual(["pushed"]);
    gates[0]?.();
    await pushed;
    await Promise.resolve();
    await Promise.resolve();
    expect(started).toEqual(["pushed", "refusal:acct_claude"]);
    gates[1]?.();
    expect(await refusal).toBe("refusal:acct_claude");
  });

  it("shares the read in flight with every other reason", async () => {
    const { reads, started, gates } = setup();
    const first = reads("pushed");
    expect(reads("interval")).toBe(first);
    gates[0]?.();
    await first;
    expect(started).toEqual(["pushed"]);
  });
});
