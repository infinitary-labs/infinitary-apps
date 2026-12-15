import { describe, expect, it } from "vitest";
import { parseCodexModelList } from "../src/core/models/piAccountLists";
import { type CatalogReadResult, ServedModels } from "../src/core/models/servedModels";

const account = { accountId: "acct_work", providerId: "openai-codex" };
const model = { slug: "gpt-6.2-sol", display_name: "GPT-6.2 Sol" };
const time = 1796256000000;

// The account-policy specification requires dated discovery without changing listing rails or scheduling.
describe("Daybreak discovery provenance", () => {
  it.each([
    [undefined, "absent", undefined],
    [{ cyber: [] }, "empty", []],
    [{ cyber: ["standard", "daybreak_blue"] }, "offered", ["standard", "daybreak_blue"]],
    [{ cyber: ["future_program"] }, "unknown", ["future_program"]],
    [{ cyber: null }, "unknown", undefined],
    [null, "unknown", undefined],
  ])("keeps the meaning of metadata %j", async (programs, state, expectedPrograms) => {
    const models = parseCodexModelList({
      models: [
        { ...model, ...(programs === undefined ? {} : { available_access_programs: programs }) },
      ],
    });
    expect(models).toHaveLength(1);
    const served = new ServedModels({
      readers: { "openai-codex": async () => ({ status: "ok", models: models ?? [] }) },
      accounts: () => [account],
      now: () => time,
    });
    await served.refresh(account.accountId);
    expect(served.daybreakReadings(account.accountId)).toEqual([
      {
        accountId: "acct_work",
        modelId: "gpt-6.2-sol",
        readAt: time,
        state,
        stale: false,
        ...(expectedPrograms === undefined ? {} : { programs: expectedPrograms }),
      },
    ]);
    expect(served.daybreakReadings("acct_personal")).toEqual([]);
  });

  it("keeps the original read date through aging and a failed refresh, then forgets removed accounts", async () => {
    let now = time;
    let calls = 0;
    let answer: CatalogReadResult = {
      status: "ok",
      models:
        parseCodexModelList({
          models: [
            {
              ...model,
              available_access_programs: { cyber: ["daybreak_blue"] },
            },
          ],
        }) ?? [],
    };
    const served = new ServedModels({
      readers: {
        "openai-codex": async () => {
          calls++;
          return answer;
        },
      },
      accounts: () => [account],
      now: () => now,
    });
    await served.refresh(account.accountId);
    now += 24 * 60 * 60 * 1000;
    expect(served.daybreakReadings(account.accountId)[0]).toMatchObject({
      readAt: time,
      stale: true,
      state: "offered",
    });
    expect(calls).toBe(1);
    answer = { status: "failed", reason: "timeout" };
    await served.refresh(account.accountId);
    expect(served.read(account.accountId)).toBeUndefined();
    expect(served.daybreakReadings(account.accountId)[0]).toEqual({
      accountId: "acct_work",
      modelId: "gpt-6.2-sol",
      readAt: time,
      stale: true,
      state: "failed",
      failedAt: time + 86400000,
      programs: ["daybreak_blue"],
    });
    expect(calls).toBe(2);
    served.forget(account.accountId);
    expect(served.daybreakReadings(account.accountId)).toEqual([]);
    expect(served.daybreakFailedAt(account.accountId)).toBeUndefined();
  });

  it("preserves discovery even when the listing safety rail refuses to narrow models", async () => {
    const served = new ServedModels({
      readers: {
        "openai-codex": async () => ({
          status: "ok",
          models:
            parseCodexModelList({
              models: [
                {
                  ...model,
                  available_access_programs: { cyber: ["daybreak_blue"] },
                },
              ],
            }) ?? [],
        }),
      },
      accounts: () => [account],
      now: () => time,
      accept: () => ({ ok: false, detail: "omits a kept model" }),
    });
    expect(await served.refresh(account.accountId)).toBe("failed");
    expect(served.read(account.accountId)).toBeUndefined();
    expect(served.daybreakReadings(account.accountId)[0]).toMatchObject({
      state: "offered",
      stale: false,
    });
    expect(served.daybreakFailedAt(account.accountId)).toBeUndefined();
  });
});
