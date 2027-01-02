import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import type { ApprovalMode } from "@shared/approvalMode";
import { INVOKE_CHANNELS } from "@shared/ipc";
import type { ModelSlotsView } from "@shared/modelSlots";
import { type PiModelRefView, type RoutingSettings, servedModelKey } from "@shared/quota";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { requests } from "../scripts/phone-requests";
import type {
  PhonePageEvent,
  PhonePageOutput,
  PhoneRow,
} from "../src/renderer/src/settings/phoneSettingsPage";
import { type QuotaFixtureSnapshot, seedQuotaFixture } from "./e2e/quotaFixtures";
import { phoneFile } from "./helpers/phoneFiles";
import { startPhoneHome } from "./helpers/phoneHome";
import { PHONE_SETTINGS_ACCOUNTS } from "./helpers/phoneSettings";
import { scratchDir } from "./helpers/scratchDirs";

// INF-24990's plan, "Models and routing": everything a computer's window sets about models, set from a
// phone. This file owns that each change a person presses is made on a real home and read back from it;
// the apps' journeys walk a few of them on a screen.
// Fixture: the phone check's own home with invented accounts (tests/helpers/phoneSettings.ts), asked as a
// paired phone asks it, by the step both apps run.
// Budget: one local TLS home with a paired client.
vi.setConfig({ testTimeout: 15_000 });

/** The written file both apps ship, run with nothing but the language itself, as a phone runs it. */
const script = vm.createContext({});
vm.runInContext(phoneFile("ios/Infinitary/InfinitaryApp/SettingsWords.generated.js"), script);
const written = vm.runInContext("PhoneSettingsWords.page", script) as (
  name: string,
  input: string,
) => string;
const settingsPage = (input: unknown) =>
  JSON.parse(written("settings", JSON.stringify(input))) as PhonePageOutput;

type Home = Awaited<ReturnType<typeof startPhoneHome>>;
type Ask = Parameters<Parameters<Home["asPhone"]>[0]>[0];

/** A phone on the Models page: the step both apps run, and the paired connection. */
class Phone {
  private out: PhonePageOutput | null = null;
  private answers: Record<string, unknown> = {};
  private refused: Record<string, string> = {};
  /** Each request the page made, readings and changes alike. */
  readonly asked = new Set<string>();

  constructor(
    private readonly ask: Ask,
    private readonly changes: string[],
  ) {}

  async read<Value>(channel: string, args: unknown[] = []): Promise<Value> {
    const line = await this.ask(channel, args);
    if (line.ok !== true) throw new Error(`${channel}: ${JSON.stringify(line)}`);
    return line.value as Value;
  }

  get page() {
    if (!this.out?.view) throw new Error("The phone shows no page");
    return this.out.view;
  }

  row(id: string): PhoneRow {
    const row = this.page.rows.find((one) => one.id === id);
    if (!row) throw new Error(`No row ${id} in ${JSON.stringify(this.page, null, 1)}`);
    return row;
  }

  async open(...rows: string[]): Promise<void> {
    await this.happen({ type: "open", page: "models" });
    for (const row of rows) await this.press(row);
  }

  async press(row: string, value?: string): Promise<void> {
    this.row(row);
    await this.happen({ type: "press", row, value });
  }

  private async happen(event: Record<string, unknown>): Promise<void> {
    this.out = settingsPage({
      state: this.out?.state ?? null,
      event: { ...event, fresh: randomUUID() } as PhonePageEvent,
      facts: {
        home: "Test Mac mini",
        canChange: true,
        reached: true,
        asksOwner: true,
        changes: this.changes,
        answers: this.answers,
        refused: this.refused,
        now: Date.now(),
      },
    });
    for (const effect of this.out.effects) {
      if (effect.do === "read") {
        for (const { as, channel, args = [] } of effect.reads) {
          this.asked.add(channel);
          const line = await this.ask(channel, args);
          if (line.ok === true) this.answers = { ...this.answers, [as]: line.value };
          else this.refused = { ...this.refused, [as]: String(line.error) };
        }
        await this.happen({ type: "look" });
      }
      if (effect.do !== "send") continue;
      this.asked.add(effect.channel);
      const line = await this.ask(effect.channel, effect.args);
      if (line.ok === true && effect.takes)
        this.answers = { ...this.answers, [effect.takes]: line.value };
      await this.happen({
        type: "sent",
        id: effect.id,
        ok: line.ok === true,
        value: line.value,
        error: line.error,
      });
    }
  }
}

/** This home's Work account answers too: a choice of account needs two that can, and the shared home has one. */
async function letWorkAnswer(home: Home, root: string): Promise<void> {
  const dir = join(root, "allowance");
  const snapshot: QuotaFixtureSnapshot = JSON.parse(
    readFileSync(join(dir, "snapshot.json"), "utf8"),
  );
  const { personal, work } = PHONE_SETTINGS_ACCOUNTS;
  const windows = snapshot.providers.find((row) => row.accountId === personal)?.windows ?? [];
  seedQuotaFixture(dir, {
    ...snapshot,
    providers: snapshot.providers.map((row) =>
      row.accountId === work ? { ...row, status: "ok", windows } : row,
    ),
  });
  await home.asPhone(async (ask) => {
    const line = await ask("inf:quota:refresh", []);
    if (line.ok !== true) throw new Error(JSON.stringify(line));
  });
}

describe("a phone sets the first mate's and the crew's models", () => {
  let home: Home;
  const asked = new Set<string>();

  beforeAll(async () => {
    vi.stubEnv("PI_OFFLINE", "1");
    for (const name of ["INFINITARY_CONNECTION_LOOPBACK_PORT", "INFINITARY_DNS_SD"])
      vi.stubEnv(name, process.env[name]);
    const root = scratchDir("infinitary-phone-models-");
    home = await startPhoneHome(root, undefined, { settings: true });
    await letWorkAnswer(home, root);
  }, 60_000);
  afterAll(async () => {
    await home?.close();
    vi.unstubAllEnvs();
  });

  const asPhone = (work: (phone: Phone) => Promise<void>) =>
    home.asPhone(async (ask) => {
      const phone = new Phone(ask, ["crew-approval", "model-check"]);
      await work(phone);
      for (const channel of phone.asked) asked.add(channel);
    });
  const keyOf = (model: { provider: string; id: string }) => `${model.provider}/${model.id}`;

  it("puts a model in a level, sets its effort and speed, and takes it out", () =>
    asPhone(async (phone) => {
      const board = () => phone.read<ModelSlotsView>("inf:models:slots");
      const before = await board();
      const model = before.models.find(
        (one) =>
          one.provider === "openai-codex" &&
          one.slots.length > 0 &&
          !one.slots.includes("low") &&
          (one.reasoningCapabilities?.levels.length ?? 0) > 1,
      );
      if (!model) throw new Error(JSON.stringify(before));
      const key = keyOf(model);
      const now = async () => (await board()).models.find((one) => keyOf(one) === key);

      await phone.open("level:low", "add:low");
      await phone.press(`take:${key}`);
      // Added, the page is the level again, with the model on it.
      expect(phone.page.title).toBe("Simple");
      phone.row(`model:${key}`);
      expect((await now())?.slots).toContain("low");

      await phone.press(`model:${key}`);
      await phone.press(`reasoning:low:${key}`);
      await phone.press("pick", "low");
      expect((await now())?.reasoning?.low?.chosen).toBe("low");
      expect(phone.row("pick")).toMatchObject({ value: "low" });
      await phone.press("pick", "");
      expect((await now())?.reasoning?.low?.chosen).toBeUndefined();

      await phone.open("level:low", `model:${key}`);
      await phone.press("use:low", "off");
      expect((await now())?.slots).toEqual(model.slots);
      await phone.press("speed", "fast");
      expect((await now())?.speed).toBe("fast");
      await phone.press("speed", "standard");
      expect((await now())?.speed ?? "standard").toBe("standard");
      // The computer keeps a pin under the allowance catalog's name for the provider.
      const first = async () =>
        (await phone.read<RoutingSettings>("inf:settings:routing:get")).pins.map(servedModelKey);
      await phone.press("always", "on");
      expect(await first()).toEqual([servedModelKey(model)]);
      await phone.press("always", "off");
      expect(await first()).toEqual([]);

      await phone.open("reset");
      await phone.press("ask:reset", "yes");
      expect((await now())?.slots).toEqual(model.slots);
    }));

  it("chooses the first mate's model and account", () =>
    asPhone(async (phone) => {
      const model = async () => {
        const now = await phone.read<PiModelRefView | null>("inf:settings:firstmate-model:get");
        return now && keyOf(now);
      };
      // Automatic has the computer pick one itself and keep it, once its first mate is ready.
      await phone.open("firstmate");
      await phone.press("firstmate-model", "");
      const own = await vi.waitFor(async () => {
        const picked = await model();
        if (!picked) throw new Error("The computer picked no model yet");
        return picked;
      }, 5_000);

      await phone.open("firstmate");
      const pick = phone.row("firstmate-model");
      if (pick.kind !== "pick") throw new Error("The model is no pick");
      const codex = pick.options.find(
        (option) => option.id.startsWith("openai-codex/") && option.id !== own,
      );
      if (!codex) throw new Error(JSON.stringify(pick));
      await phone.press("firstmate-model", codex.id);
      expect(await model()).toBe(codex.id);

      // Each in turn, so neither can pass as the account the computer already had.
      for (const account of [PHONE_SETTINGS_ACCOUNTS.work, PHONE_SETTINGS_ACCOUNTS.personal]) {
        await phone.open("account");
        await phone.press("firstmate-account", account);
        expect(await phone.read("inf:settings:firstmate-account:get")).toBe(account);
      }

      await phone.open("firstmate");
      await phone.press("firstmate-model", "");
      await vi.waitFor(async () => expect(await model()).toBe(own), 5_000);
    }));

  it("sets how the crew acts and what a task may spend unasked", () =>
    asPhone(async (phone) => {
      const mode = async () =>
        (await phone.read<{ pick: ApprovalMode }>("inf:settings:crew-actions:get")).pick;
      await phone.open();
      await phone.press("crew-actions", "ask");
      expect(await mode()).toBe("ask");
      await phone.press("crew-actions", "full");
      expect(await mode()).toBe("full");

      const limit = async () =>
        (await phone.read<{ limit: unknown }>("inf:settings:cost-limit:get")).limit;
      await phone.press("cost-limit", "off");
      expect(await limit()).toEqual({ none: true });
      await phone.press("cost-limit", "on");
      await phone.press("cost-amount", "12.5");
      expect(await limit()).toEqual({ usd: 12.5 });
    }));

  it("asks only for what a phone may", () => {
    const published = Object.values(requests) as string[];
    expect(asked.size).toBeGreaterThan(10);
    for (const channel of asked) {
      expect(published).toContain(channel);
      expect(INVOKE_CHANNELS).toContain(channel);
    }
  });
});
