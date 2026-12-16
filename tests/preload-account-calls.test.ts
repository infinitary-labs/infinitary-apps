import { invokeContract } from "@shared/ipc";
import { describe, expect, it } from "vitest";
import { createApi } from "../src/preload/api";

/**
 * Outside issue 585: a second GitHub account is signed out, or given its own
 * Commits as identity, from the window with its login after the computer's
 * slot. A slot left absent becomes null in the connection's JSON frame, and the
 * request schema must take it. This reads what the window API sends against the
 * published contract, with that undefined-to-null step.
 */

const IDENTITY = { name: "Side Gig", email: "side@example.test" };
const REVISION = "a".repeat(64);

function windowCalls() {
  const sent: { channel: string; args: unknown[] }[] = [];
  const api = createApi(
    {
      invoke: async (channel, ...args) => {
        // The connection's JSON frame turns an absent argument in the middle of the list into null.
        sent.push({ channel, args: args.map((arg) => (arg === undefined ? null : arg)) });
        return new Promise<never>(() => {});
      },
      on: () => {},
      off: () => {},
    },
    { pathForFile: () => "" },
  );
  return { api, sent };
}

function mainReads(channel: string, args: unknown[]): boolean {
  const entry = (
    invokeContract as Record<string, { request: { safeParse(v: unknown): { success: boolean } } }>
  )[channel];
  return entry?.request.safeParse(args).success ?? false;
}

describe("the window's calls for another account of a host", () => {
  it("sign out of the second account reaches the main process as a request it reads", () => {
    const { api, sent } = windowCalls();
    void api.forges.signOut("github.com", undefined, "side-gig");
    expect(sent).toHaveLength(1);
    const [call] = sent;
    expect(call && mainReads(call.channel, call.args)).toBe(true);
  });

  it("saving the second account's Commits as reaches the main process as a request it reads", () => {
    const { api, sent } = windowCalls();
    void api.forges.setCommitIdentity("github.com", IDENTITY, REVISION, undefined, "side-gig");
    expect(sent).toHaveLength(1);
    const [call] = sent;
    expect(call && mainReads(call.channel, call.args)).toBe(true);
  });

  it("the default account's calls, and an older view's shape without a login, still read", () => {
    const { api, sent } = windowCalls();
    void api.forges.signOut("github.com");
    void api.forges.signOut("github.com", "mac-mini");
    void api.forges.setCommitIdentity("github.com", IDENTITY, REVISION);
    void api.forges.setCommitIdentity("github.com", IDENTITY, REVISION, "mac-mini");
    expect(sent.map((call) => mainReads(call.channel, call.args))).toEqual([
      true,
      true,
      true,
      true,
    ]);
  });
});
