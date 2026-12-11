import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ImageAccount, ImageGenerationChoice } from "@shared/imageGeneration";
import type { QuotaProviderView } from "@shared/quota";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { ImageFailure, ImageOutcome } from "../pi/codexImage";
import type { ModelRuntime } from "../pi/types";
import { parseCodexUsage } from "../quota/providers/codex";
import { generateImage, type ImageServiceOptions, imageAccountsOf } from "./imageService";

/**
 * The rule INF-11689's approved plan names for pictures: no picture request
 * reaches a Codex account whose Image generation switch is off, whose plan
 * is a Free plan, or whose allowance is spent while Keep going on credits is
 * off. Checked here on the real `generateImage`, with a stand-in for the
 * picture session that records which account each request reached.
 */

const CODEX = { provider: "openai-codex", id: "gpt-6.1-sol" };

/** The rule, written from the plan's words, never from the code. */
function mayReach(choice: ImageGenerationChoice, account: ImageAccount): boolean {
  const switchOn = choice.codex !== false;
  const free = account.plan === "free" || account.plan === "free_workspace";
  const allowanceOk = !account.spent || account.onCredits;
  return switchOn && account.enabled && !free && allowanceOk;
}

/** Every account an allowance reading and the vault can describe, up to the bound. */
const PLANS = [undefined, "free", "free_workspace", "plus", "pro"] as const;
function accountKinds(id: string): ImageAccount[] {
  const kinds: ImageAccount[] = [];
  for (const enabled of [true, false])
    for (const plan of PLANS)
      for (const spent of [false, true])
        for (const onCredits of [false, true])
          kinds.push({ id, enabled, ...(plan ? { plan } : {}), spent, onCredits });
  return kinds;
}

const CHOICES: ImageGenerationChoice[] = [{}, { codex: true }, { codex: false }];

function folder() {
  const cwd = join(scratchDir("image-service-"), "work");
  mkdirSync(cwd, { recursive: true });
  return cwd;
}

/**
 * A call's world: the switch and accounts as given, each bind and request
 * recorded, and every request answered `limited` so the call goes on to
 * every account it may try.
 */
function world(
  choice: () => ImageGenerationChoice,
  accounts: () => readonly ImageAccount[],
  answer: (accountId: string) => ImageOutcome = () => ({ drew: false, failure: "limited" }),
) {
  const reached: string[] = [];
  const options: ImageServiceOptions = {
    choice,
    accounts,
    bind: async (accountId) => ({
      backend: "pi",
      accountId,
      runtime: {} as ModelRuntime,
    }),
    open: async () => {
      throw new Error("the stand-in run opens no session");
    },
    model: () => CODEX,
    recordUsage: () => {},
    run: async (session) => {
      reached.push(String(session.accountId));
      return answer(String(session.accountId));
    },
  };
  return { reached, options };
}

describe("generate_image's accounts", () => {
  it("sends no request to an account the switch, a Free plan or a spent allowance rules out, in every case up to two accounts", async () => {
    const cwd = folder();
    const caller = (own?: string) => ({
      taskId: "task-1",
      cwd,
      roots: [cwd],
      ...(own ? { own } : {}),
    });
    const sets: ImageAccount[][] = [];
    for (const a of accountKinds("acct-a")) {
      sets.push([a]);
      for (const b of accountKinds("acct-b")) sets.push([a, b]);
    }
    let cases = 0;
    for (const choice of CHOICES)
      for (const accounts of sets)
        for (const own of [undefined, "acct-a", "acct-b"]) {
          const { reached, options } = world(
            () => choice,
            () => accounts,
          );
          const answer = await generateImage(options, caller(own), {
            prompt: "A fox",
            path: `fox-${cases}.png`,
          });
          const allowed = accounts.filter((account) => mayReach(choice, account)).map((a) => a.id);
          // Every request went to an allowed account, and each allowed account was tried once.
          expect(reached.filter((id) => !allowed.includes(id))).toEqual([]);
          expect([...reached].sort()).toEqual([...allowed].sort());
          if (allowed.length === 0) expect(answer.isError).toBe(true);
          cases += 1;
        }
    expect(cases).toBe(3 * (40 + 40 * 40) * 3);
  });

  it("tries the crewmate's own account first, then those with allowance left, then those on credits", async () => {
    const cwd = folder();
    const plus = { enabled: true, plan: "plus" };
    const { reached, options } = world(
      () => ({}),
      () => [
        { id: "on-credits", ...plus, spent: true, onCredits: true },
        { id: "left", ...plus, spent: false, onCredits: false },
        { id: "own", ...plus, spent: true, onCredits: true },
      ],
    );
    await generateImage(
      options,
      { taskId: "task-1", cwd, roots: [cwd], own: "own" },
      {
        prompt: "A fox",
        path: "fox.png",
      },
    );
    expect(reached).toEqual(["own", "left", "on-credits"]);
  });

  it("stops before the next account when the switch is turned off during a call", async () => {
    const cwd = folder();
    let on = true;
    const plus = { enabled: true, plan: "plus", spent: false, onCredits: false };
    const { reached, options } = world(
      () => ({ codex: on }),
      () => [
        { id: "acct-a", ...plus },
        { id: "acct-b", ...plus },
      ],
      () => {
        on = false;
        return { drew: false, failure: "limited" };
      },
    );
    await generateImage(
      options,
      { taskId: "task-1", cwd, roots: [cwd] },
      {
        prompt: "A fox",
        path: "fox.png",
      },
    );
    expect(reached).toEqual(["acct-a"]);
  });

  it("stops before the next account when its allowance is spent during a call", async () => {
    const cwd = folder();
    let spent = false;
    const { reached, options } = world(
      () => ({}),
      () => [
        { id: "acct-a", enabled: true, plan: "plus", spent: false, onCredits: false },
        { id: "acct-b", enabled: true, plan: "plus", spent, onCredits: false },
      ],
      () => {
        spent = true;
        return { drew: false, failure: "limited" };
      },
    );
    await generateImage(
      options,
      { taskId: "task-1", cwd, roots: [cwd] },
      {
        prompt: "A fox",
        path: "fox.png",
      },
    );
    expect(reached).toEqual(["acct-a"]);
  });

  it("says why no account drew, in the order a person would fix it", async () => {
    const cwd = folder();
    const plus = { id: "acct-a", enabled: true, plan: "plus", spent: false, onCredits: false };
    const cases: [ImageGenerationChoice, ImageAccount[], string][] = [
      [{ codex: false }, [plus], "Image generation is off in Settings > Intelligence"],
      [{}, [], "no Codex account is connected and on on this computer"],
      [{}, [{ ...plus, enabled: false }], "no Codex account is connected and on on this computer"],
      [
        {},
        [{ ...plus, plan: "free" }],
        "the Codex plan here is a Free plan, which makes no pictures",
      ],
      [
        {},
        [{ ...plus, spent: true }],
        "the Codex allowance is spent and Keep going on credits is off",
      ],
    ];
    for (const [choice, accounts, words] of cases) {
      const { options } = world(
        () => choice,
        () => accounts,
      );
      const answer = await generateImage(
        options,
        { taskId: "task-1", cwd, roots: [cwd] },
        {
          prompt: "A fox",
          path: "fox.png",
        },
      );
      expect(answer).toEqual({ text: `generate_image made nothing: ${words}.`, isError: true });
    }
  });

  it("passes only a limit on to the next account", async () => {
    const cwd = folder();
    const plus = { enabled: true, plan: "plus", spent: false, onCredits: false };
    const failures: ImageFailure[] = [
      "refused",
      "unsupported",
      "plan",
      "no-picture",
      "timeout",
      "failed",
    ];
    for (const failure of failures) {
      const { reached, options } = world(
        () => ({}),
        () => [
          { id: "acct-a", ...plus },
          { id: "acct-b", ...plus },
        ],
        () => ({ drew: false, failure }),
      );
      await generateImage(
        options,
        { taskId: "task-1", cwd, roots: [cwd] },
        {
          prompt: "A fox",
          path: "fox.png",
        },
      );
      expect(reached).toEqual(["acct-a"]);
    }
  });
});

describe("a Codex account's picture facts", () => {
  /** A whole Codex usage answer (`tests/fixtures/quota-credits`), read 2026-11-13 21:00 UTC. */
  const NOW = Date.parse("2026-11-13T21:00:00Z");
  const body = JSON.parse(
    readFileSync(
      join(__dirname, "../../../tests/fixtures/quota-credits/codex-usage-credits.json"),
      "utf8",
    ),
  ) as Record<string, Record<string, unknown>>;

  /** That reading as the quota sensor keeps it, with its plan and weekly window as given. */
  function reading(input: {
    plan?: string;
    used?: number;
    keepGoing?: boolean;
  }): QuotaProviderView {
    const rateLimit = body.rate_limit as Record<string, Record<string, unknown>>;
    const parsed = parseCodexUsage(
      {
        ...body,
        plan_type: input.plan ?? body.plan_type,
        rate_limit: {
          ...rateLimit,
          primary_window: { ...rateLimit.primary_window, used_percent: input.used ?? 84 },
        },
      } as Record<string, unknown>,
      NOW,
    );
    return {
      provider: "codex",
      label: "Codex",
      accountId: "acct-a",
      status: "ok",
      stale: false,
      windows: parsed.windows,
      ...(parsed.plan ? { plan: parsed.plan } : {}),
      ...(parsed.credits ? { credits: parsed.credits } : {}),
      ...(input.keepGoing ? { keepGoingOnCredits: true } : {}),
    };
  }
  const vault = [{ id: "acct-a", providerId: "openai-codex", enabled: true }];
  const read = (row: QuotaProviderView | null) =>
    imageAccountsOf(vault, row && { providers: [row] }, NOW, "openai-codex")[0];

  it("reads the plan and the allowance left off the newest reading", () => {
    expect(read(reading({}))).toEqual({
      id: "acct-a",
      enabled: true,
      plan: "pro",
      spent: false,
      onCredits: false,
    });
  });

  it("reads an allowance used up as spent, and on credits only with Keep going on", () => {
    expect(read(reading({ used: 100 }))).toMatchObject({ spent: true, onCredits: false });
    expect(read(reading({ used: 100, keepGoing: true }))).toMatchObject({
      spent: true,
      onCredits: true,
    });
  });

  it("reads a Free plan as the reading names it", () => {
    expect(read(reading({ plan: "free" }))).toMatchObject({ plan: "free" });
  });

  it("calls an account with no reading yet neither Free nor spent", () => {
    expect(read(null)).toEqual({ id: "acct-a", enabled: true, spent: false, onCredits: false });
  });

  it("reads only Codex accounts", () => {
    const claude = { id: "acct-c", providerId: "anthropic-claude", enabled: true };
    expect(imageAccountsOf([claude, ...vault], null, NOW, "openai-codex").map((a) => a.id)).toEqual(
      ["acct-a"],
    );
  });
});
