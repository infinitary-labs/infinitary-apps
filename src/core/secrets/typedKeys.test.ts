import { SECRET_GIVE_WORDS } from "@shared/secretGive";
import { KEY_PLACE, SECRET_APPROVAL_CARD_WORDS, SECRET_QUESTION_WORDS } from "@shared/secrets";
import { afterEach, describe, expect, it, vi } from "vitest";
import { forgeIntegrationId } from "../forge/integrationRow";
import { searchKeys } from "../search/searchKeys";
import { home, PLACES, SECRET, stopPlaces, TASK } from "./givePlacesTestKit";
import { SecretVault } from "./vault";

// Intent: a key a person types for a connection is an ordinary secret the
// connection and the crew both use, never one the crew is told it cannot have
// (docs/secrets.md, "One key for a connection and your crewmates"). Which
// value reaches what is typedKeys.rule.test.ts's.
afterEach(stopPlaces);

function searching() {
  const h = home();
  const search = searchKeys({
    keys: h.f.settings,
    settings: h.settings,
    urls: { brave: "http://127.0.0.1:9/", "exa-key": "http://127.0.0.1:9/" },
  });
  return { h, search };
}

const unused = async (h: ReturnType<typeof home>, ref: string) => {
  const entry = (await h.f.settings.view()).entries.find((one) => one.ref === ref);
  if (!entry) throw new Error("The secret is not kept.");
  const { version, revision } = entry;
  return h.f.settings.action({ kind: "forget-unused", ref, version, revision });
};

describe("a key typed for a connection", () => {
  it("is one row and one secret in the crew's list, each naming what uses it", async () => {
    const { h, search } = searching();
    await search.add("brave", "a-typed-key");
    const { entries } = await h.f.settings.view();
    expect(entries).toEqual([
      expect.objectContaining({
        label: "Brave Search API key",
        usedBy: [{ place: "web-search", id: "brave", name: "Brave Search" }],
      }),
    ]);
    expect(await h.f.settings.commandFor({ task: TASK }).list()).toEqual([
      expect.objectContaining({
        ref: entries[0]?.ref,
        label: "Brave Search API key",
        usedBy: ["Brave Search"],
      }),
    ]);
  });

  it("never takes the name a copy left by an earlier version follows, so Replace reaches its own use alone", async () => {
    const { h, search } = searching();
    await h.f.put("brave-search-api-key");
    await h.f.owner().putSecret("left-over", "Left over", Buffer.from("an-earlier-key"), {
      discoverable: false,
      source: { ref: "brave-search-api-key", version: 1 },
    });
    // That version's Forget removed the secret alone.
    const { remove } = SecretVault.prototype;
    const earlier = vi.spyOn(SecretVault.prototype, "remove").mockImplementation(function (
      this: SecretVault,
      ref,
    ) {
      return ref === "left-over" ? Promise.resolve() : remove.call(this, ref);
    });
    await h.f.owner().forgetSecret("brave-search-api-key");
    earlier.mockRestore();
    expect((await h.f.entries()).map(({ ref }) => ref)).toEqual(["left-over"]);
    await search.add("brave", "a-typed-key");
    await search.add("brave", "a-newer-key");
    const entries = await h.f.entries();
    expect(entries.find(({ ref }) => ref === "left-over")?.version).toBe(1);
    expect(entries.find(({ label }) => label === "Brave Search API key")?.version).toBe(2);
  });

  it("uses a secret that already holds the same value, which keeps its name", async () => {
    const { h, search } = searching();
    await h.f.put(SECRET);
    await search.add("brave", `invented-${SECRET}`);
    const { entries } = await h.f.settings.view();
    expect(entries.map(({ label, usedBy }) => [label, usedBy?.map(({ name }) => name)])).toEqual([
      [SECRET, ["Brave Search"]],
    ]);
  });

  it("asks for another once its secret is forgotten", async () => {
    const { h, search } = searching();
    await search.add("brave", "a-typed-key");
    const [secret] = (await h.f.settings.view()).entries;
    expect((await h.f.settings.view()).missingKeys).toEqual([]);
    await h.f.owner().forgetSecret(secret?.ref ?? "");
    const view = await h.f.settings.view();
    expect(view.entries).toEqual([]);
    expect(view.missingKeys).toEqual([{ place: "web-search", id: "brave" }]);
    expect(h.settings.getWebSearchKeys()).toEqual([
      expect.objectContaining({ service: "brave", refused: true }),
    ]);
  });

  it("is deleted with its connection only when asked and nothing else uses it", async () => {
    const { h, search } = searching();
    await search.add("brave", "a-typed-key");
    await search.add("exa-key", "a-typed-key");
    const [secret] = (await h.f.settings.view()).entries;
    const ref = secret?.ref ?? "";
    await search.remove("brave");
    expect((await unused(h, ref)).message).toBe(SECRET_QUESTION_WORDS.notForgotten);
    await search.remove("exa-key");
    expect((await h.f.settings.view()).entries).toEqual([
      expect.objectContaining({ ref, usedBy: [] }),
    ]);
    expect((await unused(h, ref)).entries).toEqual([]);
  });
});

describe("a crewmate's use of a key a connection uses too", () => {
  const cardOf = async (place: string) => {
    const h = home();
    await h.f.put(SECRET);
    const joined = await PLACES[place]?.(h);
    if (!joined) throw new Error("No such place.");
    await h.give(joined.to);
    await h.f.click(SECRET_GIVE_WORDS.allow, h.card());
    await h.ended();
    const cards = h.f.cards.length;
    await h.f.settings.commandFor({ task: TASK }).inject({
      id: "program",
      reason: "Try the service",
      cwd: h.root,
      argv: ["/usr/bin/true"],
      env: { KEY: SECRET },
    });
    return h.f.cards.slice(cards).at(-1)?.body ?? "";
  };
  const reach = (place: string, name: string) =>
    SECRET_APPROVAL_CARD_WORDS.reach([{ place, name }]) ?? "no words";

  it("says what the key reaches", async () => {
    expect(await cardOf("web-search")).toContain(reach("web-search", "Brave Search"));
  });

  it("says a cloud provider's reaches every sandbox, outside the monthly limit", async () => {
    const words = reach("cloud-sandboxes", "E2B");
    expect(words).toContain("outside your monthly limit");
    expect(await cardOf("cloud-sandboxes")).toContain(words);
  });
});

// A row in Settings finds its key by these two words, so one that differs shows no key at all.
describe("the connection a secret's row names", () => {
  const host = "gitlab.example.com";
  const ROW: Partial<Record<string, string>> = {
    [KEY_PLACE.reporting]: "connection",
    [KEY_PLACE.webSearch]: "brave",
    [KEY_PLACE.codeHost]: forgeIntegrationId("gitlab", host),
  };

  it("has a place for every connection a key goes to", () => {
    // An MCP server's and a custom API's are given in tests of their own.
    const places = [...Object.keys(PLACES), KEY_PLACE.mcp, KEY_PLACE.customApi];
    expect(places.sort()).toEqual(Object.values(KEY_PLACE).sort());
  });

  it.each(Object.keys(PLACES))("is the one %s shows in Settings", async (place) => {
    const h = home();
    await h.f.put(SECRET);
    const joined = await PLACES[place]?.(h);
    if (!joined) throw new Error("No such place.");
    await h.give(joined.to);
    await h.f.click(SECRET_GIVE_WORDS.allow, h.card());
    await h.ended();
    const [secret] = (await h.f.settings.view()).entries;
    expect(secret?.usedBy).toEqual([
      expect.objectContaining({ place, id: ROW[place] ?? expect.any(String) }),
    ]);
  });
});
