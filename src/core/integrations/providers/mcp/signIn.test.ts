import { MCP_OWN_APP_PORT, mcpOwnAppReturn } from "@shared/integrations";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { requestDeadlinesOnLoadClock, unitLoadClock } from "../../../../../tests/helpers/budgets";
import { claimedPort } from "../../../../../tests/helpers/claimedPort";
import {
  type SignInStandIn,
  type SignInStandInOptions,
  serveSignInNotes,
} from "../../../../../tests/helpers/mcpSignInStandIn";
import { type McpChallenge, type McpOwnApp, signInToServer } from "./signIn";

/**
 * Issue #799: a sign-in that gives a lasting key only for `offline_access`
 * ended with its first access key. The scope is asked only where the
 * sign-in's document lists it, and its consent prompt joins any the page
 * address already asks.
 */

const served: SignInStandIn[] = [];

beforeEach(() => requestDeadlinesOnLoadClock(unitLoadClock()));

afterEach(async () => {
  for (const standIn of served.splice(0)) await standIn.close();
});

async function signIn(
  options: SignInStandInOptions,
  challenge: McpChallenge = {},
  own: { app: McpOwnApp; declared: readonly string[]; port: number } | undefined = undefined,
) {
  const standIn = await serveSignInNotes("modern", options);
  served.push(standIn);
  const pages: URL[] = [];
  const issued = await signInToServer({
    name: "Notes",
    server: standIn.url,
    network: "local",
    challenge,
    signal: new AbortController().signal,
    now: Date.now,
    appPort: own?.port ?? MCP_OWN_APP_PORT,
    ...(own ? { app: own.app, declared: own.declared } : {}),
    open: async (page) => {
      pages.push(new URL(page));
      await standIn.browse(page);
    },
  });
  return { page: pages[0]?.searchParams, issued };
}

describe("the scopes an MCP sign-in asks", () => {
  it("adds offline_access to the server's documented scopes, and gets a lasting key", async () => {
    const { page, issued } = await signIn({ offline: true });
    expect(page?.get("scope")).toBe("notes:read notes:write offline_access");
    expect(issued.refreshToken).toEqual(expect.any(String));
  });

  it("asks only the server's own scopes of a sign-in that does not list it", async () => {
    const { page } = await signIn({}, { scope: "notes:read notes:write" });
    expect(page?.get("scope")).toBe("notes:read notes:write");
  });

  it("asks consent in the one prompt the sign-in's page already carries", async () => {
    const { page } = await signIn({ offline: true, prompt: "login" });
    expect(page?.getAll("prompt")).toEqual(["login consent"]);
  });

  it("asks consent alone where the page address carries an empty prompt", async () => {
    const { page } = await signIn({ offline: true, prompt: "" });
    expect(page?.getAll("prompt")).toEqual(["consent"]);
  });

  it("leaves the prompts of a sign-in it adds no scope to", async () => {
    const { page } = await signIn(
      { prompt: "login&prompt=select_account" },
      { scope: "notes:read notes:write" },
    );
    expect(page?.getAll("prompt")).toEqual(["login", "select_account"]);
  });

  // The app's declared list bounds the scopes (its sign-in page refuses one the
  // app lacks), so offline_access, which no manifest declares, is not added.
  it("adds nothing to the scopes an own app declares", async () => {
    const port = await claimedPort();
    const { page } = await signIn(
      {
        offline: true,
        register: false,
        ownApp: { id: "own-app-1", redirect: mcpOwnAppReturn(port), scopes: ["notes:read"] },
      },
      { scope: "notes:read notes:write" },
      { app: { clientId: "own-app-1" }, declared: ["notes:read"], port },
    );
    expect(page?.get("scope")).toBe("notes:read");
    expect(page?.getAll("prompt")).toEqual([]);
  });
});
