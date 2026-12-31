import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Card, CardAnswer } from "@shared/cards";
import { batchSetupField, SETUP_CARD_FIELDS } from "@shared/projectSetup";
import type { ProjectAccountOffer, RepoSetupSpec } from "@shared/repos";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { CoreDispatch } from "../dispatcher";
import { type ProjectSetupFacts, ProjectSetups, setupRowToken } from "./projectSetups";

/**
 * A folder inside a project that fixed an account asks which account the new
 * project uses before it is saved (docs/subscriptions-tab.md, "A project's
 * Account"): the setup card carries the question as its Account row, and what
 * the row shows selected when the captain presses Add project is what the
 * setup is sent with.
 */
describe("the setup card's Account row", () => {
  type RaisedCard = Omit<Card, "author" | "priority" | "status" | "createdAt">;
  const studio = { key: "acct_b", name: "Claude Studio" };
  const work = { key: "acct_a", name: "Claude Work" };

  const harness = (
    offer: ProjectAccountOffer | null,
    options: { origin?: string; accountNote?: string } = {},
  ) => {
    const home = scratchDir("infinitary-setup-account-");
    const folder = join(home, "dome");
    mkdirSync(folder);
    const cards: RaisedCard[] = [];
    const sent: RepoSetupSpec[] = [];
    const told: ProjectSetupFacts[] = [];
    const broadcast: string[] = [];
    const setups = new ProjectSetups({
      repos: {
        check: async () => ({
          name: "dome",
          origin: options.origin ?? null,
          host: null,
          startsGit: false,
        }),
        batchesOffered: () => false,
        list: () => [],
      },
      devices: () => [],
      raiseCard: (card) => cards.push(card),
      tell: (facts) => told.push(facts),
      broadcast: (note) => broadcast.push(JSON.stringify(note)),
      home,
    });
    setups.bindDispatch((async (channel: string, args: unknown[]) => {
      if (channel === "inf:projects:account-offer") return offer;
      if (channel === "inf:repos:setup") {
        const spec = args[0] as RepoSetupSpec;
        sent.push(spec);
        return {
          created: true,
          repo: { id: "r-dome", name: "dome", path: folder },
          ...(options.accountNote ? { accountNote: options.accountNote } : {}),
        };
      }
      if (channel === "inf:repos:configure") return { id: "r-dome", name: "dome" };
      throw new Error(`unexpected ${channel}`);
    }) as CoreDispatch);
    return { setups, cards, sent, folder, told, broadcast };
  };

  /** Each option of the Account select named `field`, the selected one with a trailing *. */
  const options = (body: string, field: string): string[] => {
    const select = new RegExp(`<select name="${field}"[^>]*>(.*?)</select>`).exec(body)?.[1] ?? "";
    return [...select.matchAll(/<option value="([^"]*)"( selected)?>/g)].map(
      (match) => `${match[1]}${match[2] ? "*" : ""}`,
    );
  };

  const press = async (
    setups: ProjectSetups,
    card: RaisedCard | undefined,
    answers: CardAnswer[],
  ) => {
    const effect = card?.actions[0]?.effect;
    if (effect?.kind !== "host") throw new Error("expected host effect");
    await setups.add(effect.arg, answers);
  };

  it("shows the holder's account selected, beside the accounts the new project may take and any account", async () => {
    const { setups, cards, folder } = harness({
      proposed: { ...studio, serves: true },
      accounts: [work, studio],
    });
    await setups.propose({ kind: "adopt", path: folder });
    const body = cards[0]?.body ?? "";
    expect(options(body, SETUP_CARD_FIELDS.account)).toEqual(["acct_a", "acct_b*", "any"]);
    expect(body).toContain("uses only Claude Studio");
  });

  it("selects any account and says why when the holder's account cannot serve the new project", async () => {
    const { setups, cards, folder } = harness({
      proposed: { ...work, serves: false },
      accounts: [studio],
    });
    await setups.propose({ kind: "adopt", path: folder });
    const body = cards[0]?.body ?? "";
    expect(options(body, SETUP_CARD_FIELDS.account)).toEqual(["acct_b", "any*"]);
    expect(body).toContain("leaves out a new project");
  });

  it("draws no Account row for a folder that asks nothing", async () => {
    const { setups, cards, folder } = harness(null);
    await setups.propose({ kind: "adopt", path: folder });
    expect(cards[0]?.body).not.toContain(`name="${SETUP_CARD_FIELDS.account}"`);
  });

  it("adds the project with the account the row showed selected when no pick arrived", async () => {
    const { setups, cards, sent, folder } = harness({
      proposed: { ...studio, serves: true },
      accounts: [studio],
    });
    await setups.propose({ kind: "adopt", path: folder });
    await press(setups, cards[0], []);
    expect(sent).toEqual([{ kind: "adopt", path: folder, projectAccount: "acct_b" }]);
  });

  it("adds the project with the account the captain picked instead, or any account", async () => {
    const { setups, cards, sent, folder } = harness({
      proposed: { ...studio, serves: true },
      accounts: [work, studio],
    });
    await setups.propose({ kind: "adopt", path: folder });
    await press(setups, cards[0], [
      { name: SETUP_CARD_FIELDS.account, values: ["acct_a"], changed: true },
    ]);
    await press(setups, cards[0], [
      { name: SETUP_CARD_FIELDS.account, values: ["any"], changed: true },
    ]);
    expect(sent.map((spec) => (spec.kind === "adopt" ? spec.projectAccount : "none"))).toEqual([
      "acct_a",
      null,
    ]);
  });

  it("adds a folder that asked nothing with no account in its setup", async () => {
    const { setups, cards, sent, folder } = harness(null);
    await setups.propose({ kind: "adopt", path: folder });
    await press(setups, cards[0], []);
    expect(sent).toEqual([{ kind: "adopt", path: folder }]);
  });

  it("names each batch row's Account field by its project", async () => {
    const { setups, cards, sent, folder } = harness({
      proposed: { ...studio, serves: true },
      accounts: [studio],
    });
    const other = join(folder, "..", "orchard");
    mkdirSync(other);
    await setups.propose({
      kind: "batch",
      projects: [
        { kind: "adopt", path: folder },
        { kind: "adopt", path: other },
      ],
    });
    const token = setupRowToken({ kind: "adopt", path: folder });
    const field = batchSetupField(token, SETUP_CARD_FIELDS.account);
    expect(options(cards[0]?.body ?? "", field)).toEqual(["acct_b*", "any"]);
    await press(setups, cards[0], [
      { name: SETUP_CARD_FIELDS.include, values: [token], changed: true },
      { name: field, values: ["any"], changed: true },
    ]);
    expect(sent).toEqual([{ kind: "adopt", path: folder, projectAccount: null }]);
  });

  it("draws the question and the Account row outside every fold, on a card that carries work and on a batch row", async () => {
    const outsideFolds = (body: string) => body.replace(/<details[\s\S]*?<\/details>/g, "");
    const single = harness({ proposed: { ...work, serves: false }, accounts: [studio] });
    await single.setups.propose({ kind: "adopt", path: single.folder, work: "Review the dome" });
    expect(outsideFolds(single.cards[0]?.body ?? "")).toContain(
      `name="${SETUP_CARD_FIELDS.account}"`,
    );
    expect(outsideFolds(single.cards[0]?.body ?? "")).toContain("leaves out a new project");
    expect(single.cards[0]?.body).toContain("<details data-setup-settings");

    const batch = harness({ proposed: { ...studio, serves: true }, accounts: [studio] });
    const other = join(batch.folder, "..", "orchard");
    mkdirSync(other);
    await batch.setups.propose({
      kind: "batch",
      projects: [
        { kind: "adopt", path: batch.folder },
        { kind: "adopt", path: other },
      ],
    });
    const field = batchSetupField(
      setupRowToken({ kind: "adopt", path: batch.folder }),
      SETUP_CARD_FIELDS.account,
    );
    expect(outsideFolds(batch.cards[0]?.body ?? "")).toContain(`name="${field}"`);
  });

  it("carries the account on the fresh clone the card lands instead", async () => {
    const { setups, cards, sent, folder } = harness(
      { proposed: { ...studio, serves: true }, accounts: [work, studio] },
      { origin: "https://example.com/dome.git" },
    );
    await setups.propose({ kind: "adopt", path: folder });
    await press(setups, cards[0], [
      { name: SETUP_CARD_FIELDS.landing, values: ["clone"], changed: true },
      { name: SETUP_CARD_FIELDS.account, values: ["acct_a"], changed: true },
    ]);
    expect(sent).toMatchObject([
      { kind: "clone", origin: "https://example.com/dome.git", projectAccount: "acct_a" },
    ]);
  });

  it("reports an account refused after the save and starts no work on it", async () => {
    const { setups, cards, told, broadcast, folder } = harness(
      { proposed: { ...studio, serves: true }, accounts: [studio] },
      { accountNote: "The account chosen for this project was not taken. Use on leaves it out." },
    );
    await setups.propose({ kind: "adopt", path: folder, work: "Review the dome" });
    await press(setups, cards[0], []);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({
      outcome: "added",
      accountPending: true,
      reason: expect.stringContaining("was not taken"),
    });
    expect(told[0]).not.toHaveProperty("work");
    expect(broadcast.join()).toContain("was not taken");
  });
});
