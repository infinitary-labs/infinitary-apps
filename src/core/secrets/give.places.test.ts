import { SECRET_GIVE_WORDS } from "@shared/secretGive";
import { SECRETS_WORDS } from "@shared/secrets";
import { afterEach, describe, expect, it, vi } from "vitest";
import { home, PLACES, placeCases, SECRET, stopPlaces } from "./givePlacesTestKit";

// Intent: INF-17634, from the captain's words "the app should NEVER rely on
// the user to do manual steps like this ... the user should only need to grant
// permissions": one Allow gives a kept secret to any other key field. Each
// service tries it first, keeps it only when it works, and names where it is
// sent; a refused key changes nothing. The custom API's own cases are in
// customApiKeys.test.ts, whose fixture needs a worker of its own.
vi.setConfig({ testTimeout: 15_000 });

afterEach(stopPlaces);

describe.each(Object.entries(PLACES))("giving a kept secret to %s", placeCases);

describe("naming where a key goes", () => {
  it("answers an unknown place with every place and what each takes, asking nothing", async () => {
    const h = home();
    await h.f.put(SECRET);
    for (const join of Object.values(PLACES)) await join(h);
    const answer = await h.give({ place: "list" });
    expect(answer).toMatchObject({ state: "unavailable", refused: "place" });
    for (const place of Object.keys(PLACES)) expect(JSON.stringify(answer)).toContain(place);
    expect(await h.give({ place: "web-search", name: "altavista" })).toMatchObject({
      refused: "place",
    });
    expect(await h.give({ place: "live-voice", field: "token" })).toMatchObject({
      refused: "place",
    });
    expect(h.f.cards).toEqual([]);
  });

  it("gives nothing on Not now, or when the field got another key while the card waited", async () => {
    const h = home();
    await h.f.put(SECRET);
    const joined = await PLACES["live-voice"]?.(h);
    if (!joined) throw new Error("No live voice place.");
    await h.give(joined.to);
    await h.f.click(SECRETS_WORDS.deny, h.card());
    await h.ended();
    expect(h.heard[0]?.state).toBe("not-given");
    await h.give(joined.to, "again");
    const drawn = h.card();
    h.settings.setLiveVoiceKey("typed-meanwhile");
    await h.f.click(SECRET_GIVE_WORDS.allow, drawn).catch(() => undefined);
    await h.ended(2);
    expect(h.heard[1]?.state).toBe("changed");
    expect(h.settings.getLiveVoiceKey()).toBe("typed-meanwhile");
    expect(joined.asked).toHaveLength(0);
  });
});
