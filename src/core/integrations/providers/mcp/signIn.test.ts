import { mcpOwnAppReturn } from "@shared/integrations";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { requestDeadlinesOnLoadClock, unitLoadClock } from "../../../../../tests/helpers/budgets";
import { claimedPort } from "../../../../../tests/helpers/claimedPort";
import {
  type SignInStandIn,
  type SignInStandInOptions,
  serveSignInNotes,
} from "../../../../../tests/helpers/mcpSignInStandIn";
import { scopeToAsk, signInToServer } from "./signIn";

/**
 * #799: a sign-in that gives a lasting key only for `offline_access` ended
 * with its first access key. What the page is asked is read from the page
 * opened, and the person's browser is the stand-in's `browse`.
 */

const served: SignInStandIn[] = [];

beforeEach(() => requestDeadlinesOnLoadClock(unitLoadClock()));

afterEach(async () => {
  for (const standIn of served.splice(0)) await standIn.close();
});

async function signIn(
  options: SignInStandInOptions,
  /** The scopes an app of the person's own declares there; the sign-in then registers none. */
  own?: readonly string[],
) {
  const port = await claimedPort();
  const standIn = await serveSignInNotes("modern", {
    listed: ["notes:read"],
    ...options,
    ...(own
      ? {
          register: false,
          ownApp: { id: "own-app-1", redirect: mcpOwnAppReturn(port), scopes: own },
        }
      : {}),
  });
  served.push(standIn);
  const pages: URLSearchParams[] = [];
  const signedIn = signInToServer({
    name: "Notes",
    server: standIn.url,
    network: "local",
    challenge: {},
    signal: new AbortController().signal,
    now: Date.now,
    appPort: port,
    ...(own ? { app: { clientId: "own-app-1" } } : {}),
    open: async (page) => {
      pages.push(new URL(page).searchParams);
      await standIn.browse(page);
    },
  });
  return { pages, signedIn };
}

describe("the offline_access an MCP sign-in asks", () => {
  it("joins the server's scopes where the sign-in lists it, and brings a lasting key", async () => {
    const { pages, signedIn } = await signIn({ offline: true });
    expect((await signedIn).refreshToken).toEqual(expect.any(String));
    expect(pages.map((page) => page.get("scope"))).toEqual(["notes:read offline_access"]);
  });

  it("joins consent to the one prompt the page's address already carries", async () => {
    const { pages, signedIn } = await signIn({ offline: true, prompt: "login" });
    await signedIn;
    expect(pages[0]?.getAll("prompt")).toEqual(["login consent"]);
  });

  it("joins it too where the server itself names offline_access", async () => {
    const { pages, signedIn } = await signIn({
      listed: ["notes:read", "offline_access"],
      prompt: "login",
    });
    await signedIn;
    expect(pages[0]?.getAll("prompt")).toEqual(["login consent"]);
  });

  it("forces no consent page for the person's own app, which an administrator may have approved", async () => {
    const { pages, signedIn } = await signIn({ offline: true }, ["notes:read", "offline_access"]);
    expect((await signedIn).refreshToken).toEqual(expect.any(String));
    expect(pages.map((page) => [page.get("scope"), page.get("prompt")])).toEqual([
      ["notes:read offline_access", null],
    ]);
  });

  it("is asked for the person's own app, and left out once its page refuses the app that scope", async () => {
    const allowed = await signIn({ offline: true }, ["notes:read", "offline_access"]);
    expect((await allowed.signedIn).refreshToken).toEqual(expect.any(String));
    expect(allowed.pages).toHaveLength(1);

    const refused = await signIn({ offline: true }, ["notes:read"]);
    expect((await refused.signedIn).accessToken).toEqual(expect.any(String));
    expect(refused.pages.map((page) => page.get("scope"))).toEqual([
      "notes:read offline_access",
      "notes:read",
    ]);
  });

  it("is left out once the sign-in refuses to register an app that asks it", async () => {
    const { pages, signedIn } = await signIn({
      offline: true,
      refusesOffline: { at: "register", status: 403, error: "insufficient_scope" },
    });
    expect((await signedIn).accessToken).toEqual(expect.any(String));
    expect(pages.map((page) => page.get("scope"))).toEqual(["notes:read"]);
  });

  it("is left out once the sign-in refuses to trade the code for a lasting key", async () => {
    const { pages, signedIn } = await signIn({
      offline: true,
      refusesOffline: { at: "token", status: 400, error: "not_allowed" },
    });
    expect((await signedIn).accessToken).toEqual(expect.any(String));
    expect(pages.map((page) => page.get("scope"))).toEqual([
      "notes:read offline_access",
      "notes:read",
    ]);
  });

  it.each([
    { at: "register", status: 503, error: "temporarily_unavailable", says: "503", pages: 0 },
    { at: "token", status: 503, error: "temporarily_unavailable", says: "unavailable", pages: 1 },
    { at: "token", status: 400, error: "invalid_grant", says: "invalid_grant", pages: 1 },
    {
      at: "token",
      status: 200,
      error: "incorrect_client_credentials",
      says: "incorrect",
      pages: 1,
    },
  ] as const)("is not given up for $error at $at", async ({ says, pages: opened, ...refusal }) => {
    const { pages, signedIn } = await signIn({ offline: true, refusesOffline: refusal });
    await expect(signedIn).rejects.toThrow(says);
    expect(pages).toHaveLength(opened);
  });

  it("opens the page once when it refuses the server's own scopes", async () => {
    const { pages, signedIn } = await signIn({}, ["notes:write"]);
    await expect(signedIn).rejects.toThrow("Notes did not sign in (invalid_scope).");
    expect(pages).toHaveLength(1);
  });
});

/**
 * The rule: a sign-in asks `offline_access` beyond what the server names
 * exactly when the sign-in's document lists it, the server names some scope
 * and the app has no fixed list; every other scope it asks is one the server
 * named, in the server's order, and a fixed list is never exceeded.
 *
 * A bounded check over every 401, document, fixed list and sign-in document
 * built from up to three scopes in order, each also left out. What is
 * expected is worked out on sets from the rule.
 */
describe("the scopes an MCP sign-in asks, for every server of up to three scopes", () => {
  const SCOPES = ["read", "offline_access", "write"];
  const lists: (readonly string[] | undefined)[] = [undefined, []];
  const grow = (list: string[]) => {
    for (const one of SCOPES)
      if (!list.includes(one)) {
        lists.push([...list, one]);
        grow([...list, one]);
      }
  };
  grow([]);

  it("adds only an offline_access the sign-in offers, and only beside scopes of the server's", () => {
    let tried = 0;
    const wrong: string[] = [];
    for (const challenge of lists)
      for (const resource of lists)
        for (const declared of lists)
          for (const signIn of lists) {
            tried++;
            const asked = scopeToAsk({
              challenge: challenge?.join(" "),
              resource,
              declared,
              signIn,
            });
            const named = challenge ?? resource ?? [];
            const kept = named.filter((one) => !declared || declared.includes(one));
            const adds =
              !declared &&
              named.length > 0 &&
              !named.includes("offline_access") &&
              signIn?.includes("offline_access") === true;
            const expected = adds ? [...kept, "offline_access"] : kept;
            if ((asked ?? "") !== expected.join(" ") && wrong.length < 5)
              wrong.push(
                `${JSON.stringify({ challenge, resource, declared, signIn })} -> ${asked}`,
              );
          }
    expect(wrong).toEqual([]);
    expect(lists).toHaveLength(17);
    expect(tried).toBe(17 ** 4);
  });
});
