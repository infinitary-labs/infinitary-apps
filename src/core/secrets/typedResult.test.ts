import { mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { secretHistorySchema, secretUseSchema } from "@shared/secrets";
import { describe, expect, it } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv } from "../hostEnv";
import { ProtectedSecrets } from "./protected";
import { receiptView } from "./receiptView";
import { type Injection, SecretRequests } from "./requests";

// Intent: INA-6's approved plan, part 1 (the captain's "Approve and build"):
// an approved secret use that names typed fields hands the crew only those
// fields after exit status 0, Always allow binds the fields with the program,
// and Allow for this task never covers a run that names them. Invented
// credentials only; a disposable custody stands in for the platform store.
const TOKEN = "sk-ant-admin-invented0Quartermaster9Q2xV7mK4tR8wL1nB6";

const COST: Injection["result"] = {
  type: "object",
  required: ["cost_usd", "period_start"],
  properties: {
    cost_usd: { type: "number", minimum: 0, maximum: 1_000_000, multipleOf: 0.01 },
    period_start: { type: "string", format: "date" },
  },
};

/** A cost program as the crew writes one: it prints more than the fields, carelessly. */
function spend(output: string, exit = 0) {
  return `#!/bin/sh
echo "using $ANTHROPIC_ADMIN_API_KEY" >&2
printf '%s' '${output}'
exit ${exit}
`;
}

function project(script: string) {
  const dir = realpathSync(scratchDir("secrets-typed-"));
  mkdirSync(join(dir, "scripts"));
  writeFileSync(join(dir, "scripts", "spend.sh"), script);
  return dir;
}

function cost(cwd: string, id: string, result: Injection["result"] | "none" = COST): Injection {
  return {
    id,
    reason: "Daily spend check",
    env: { ANTHROPIC_ADMIN_API_KEY: "anthropic-admin-api-key" },
    argv: ["/bin/sh", "scripts/spend.sh"],
    cwd,
    ...(result === "none" ? {} : { result }),
  };
}

const GOOD = `{"cost_usd": 424.80, "period_start": "2026-12-01", "debug": "${TOKEN}"}`;

async function owner() {
  const dir = scratchDir("secrets-typed-owner-");
  const custody = disposableCustody();
  const open = (initialize: boolean) =>
    ProtectedSecrets.open({
      dir,
      custody,
      initialize,
      authentication: { available: async () => true, confirm: async () => true },
      environment: () => hostEnv({}),
    });
  const backend = await open(true);
  await backend.putSecret("anthropic-admin-api-key", "Anthropic admin key", Buffer.from(TOKEN), {
    discoverable: true,
  });
  return { dir, backend, reopen: () => open(false), requests: new SecretRequests(backend) };
}

async function approve(backend: ProtectedSecrets, requests: SecretRequests, request: string) {
  const pending = requests.pending(request);
  if (!pending) throw new Error("not waiting");
  const proof = await backend.confirmUse(request, pending.digest, pending.expires, "Run it");
  await requests.approve(request, proof);
}

/** Always allow: a saved rule naming the run's own operation key. */
async function alwaysAllow(backend: ProtectedSecrets, operation: string) {
  const proposal = backend.proposeAuthority({
    rules: [{ id: "allow-cost", effect: "allow", secret: "anthropic-admin-api-key", operation }],
    devices: backend.authority()?.devices ?? [],
  });
  if (!proposal) throw new Error("no authority");
  const proof = await backend.confirmAuthority(proposal.digest, Date.now() + 300_000, "Save rule");
  expect(await backend.saveAuthority(proposal.authority, proof)).toBe("stored");
}

describe("typed result from a secret use", () => {
  it("hands back only the approved fields after exit status 0, and nothing else of the output", async () => {
    const cwd = project(spend(GOOD));
    const { dir, backend, requests } = await owner();
    const receipt = await requests.inject(cost(cwd, "cost-1"));
    expect(receipt.state).toBe("waiting");
    expect(backend.describe(receipt.request)?.facts.result).toEqual([
      { name: "cost_usd", kind: "number", minimum: 0, maximum: 1_000_000, multipleOf: 0.01 },
      { name: "period_start", kind: "date" },
    ]);
    await approve(backend, requests, receipt.request);
    expect(requests.status(receipt.request)).toEqual({
      request: receipt.request,
      state: "completed",
      exitCode: 0,
      result: { cost_usd: 424.8, period_start: "2026-12-01" },
    });
    expect(backend.history()).toMatchObject([{ state: "completed", exitCode: 0 }]);
    const everything = JSON.stringify([
      requests.receipts(),
      backend.history(),
      backend.exportHistory(),
    ]);
    expect(everything).not.toContain(TOKEN);
    expect(everything).not.toContain("debug");
    expect(readdirSync(join(dir, "runs"))).toEqual([]);
  });

  it("answers the same fields after a restart", async () => {
    const cwd = project(spend(GOOD));
    const { backend, requests, reopen } = await owner();
    const receipt = await requests.inject(cost(cwd, "cost-1"));
    await approve(backend, requests, receipt.request);
    const again = new SecretRequests(await reopen());
    expect(again.status(receipt.request)).toEqual({
      request: receipt.request,
      state: "completed",
      exitCode: 0,
      result: { cost_usd: 424.8, period_start: "2026-12-01" },
    });
  });

  // Intent: the reviewer's finding: handed-back values stay out of History, which
  // Settings, the export and the recovery archive read through a strict schema.
  it("keeps the handed-back values out of History and its export", async () => {
    const cwd = project(spend(GOOD));
    const { backend, requests } = await owner();
    const receipt = await requests.inject(cost(cwd, "cost-1"));
    await approve(backend, requests, receipt.request);
    const items = backend.history();
    expect(items).toHaveLength(1);
    expect(secretHistorySchema.safeParse(items[0]).success).toBe(true);
    expect(JSON.stringify(items)).not.toContain("424.8");
  });

  // Intent: the INA-10 review finding: the receipt the crew's wake reads carries the
  // handed-back values, but the Settings view parses a strict schema and shows none.
  it("keeps the handed-back values out of the Settings uses view", async () => {
    const cwd = project(spend(GOOD));
    const { backend, requests } = await owner();
    const receipt = await requests.inject(cost(cwd, "cost-1"));
    await approve(backend, requests, receipt.request);
    const done = requests.receipts().find((item) => item.request === receipt.request);
    expect(done?.result).toEqual({ cost_usd: 424.8, period_start: "2026-12-01" });
    const shown = receiptView({ protected: backend, requests }, done as never);
    expect(secretUseSchema.safeParse(shown).success).toBe(true);
    expect(JSON.stringify(shown)).not.toContain("424.8");
  });

  it("reads nothing from a run that exits with any other status", async () => {
    const cwd = project(spend(GOOD, 3));
    const { backend, requests } = await owner();
    const receipt = await requests.inject(cost(cwd, "cost-1"));
    await approve(backend, requests, receipt.request);
    expect(requests.status(receipt.request)).toEqual({
      request: receipt.request,
      state: "completed",
      exitCode: 3,
    });
  });

  it("names the field that did not fit and no value", async () => {
    const cwd = project(
      spend(`{"cost_usd": 2000000.00, "period_start": "2026-12-01", "debug": "${TOKEN}"}`),
    );
    const { backend, requests } = await owner();
    const receipt = await requests.inject(cost(cwd, "cost-1"));
    await approve(backend, requests, receipt.request);
    const ended = requests.status(receipt.request);
    expect(ended).toEqual({
      request: receipt.request,
      state: "completed",
      exitCode: 0,
      resultProblem: { field: "cost_usd", problem: "range" },
    });
    expect(JSON.stringify(ended)).not.toContain("2000000");
  });

  it("runs a saved decision with no card for the same fields, and asks again when a limit changes", async () => {
    const cwd = project(spend(GOOD));
    const { backend, requests } = await owner();
    const first = await requests.inject(cost(cwd, "cost-1"));
    const described = backend.describe(first.request);
    if (!described) throw new Error("not described");
    await alwaysAllow(backend, described.operation);
    await requests.cancel(first.request);

    const second = await requests.inject(cost(cwd, "cost-2"));
    await expect.poll(() => requests.status(second.request)?.state).toBe("completed");
    expect(requests.status(second.request)?.result).toEqual({
      cost_usd: 424.8,
      period_start: "2026-12-01",
    });
    expect(backend.history().find((item) => item.request === second.request)?.approval).toBe(
      "rule",
    );

    const wider = {
      ...COST,
      properties: {
        ...(COST as { properties: object }).properties,
        cost_usd: { type: "number", minimum: 0, maximum: 2_000_000, multipleOf: 0.01 },
      },
    };
    expect((await requests.inject(cost(cwd, "cost-3", wider))).state).toBe("waiting");
    // Naming no fields is a different run from naming them.
    expect((await requests.inject(cost(cwd, "cost-4", "none"))).state).toBe("waiting");
  });

  it("never covers a run that names fields with Allow for this task", async () => {
    const cwd = project(spend(GOOD));
    const { backend, requests } = await owner();
    const plain = await requests.inject(cost(cwd, "plain", "none"), { task: "task-1" });
    expect(backend.describe(plain.request)?.forTask).toBe("task-1");
    const typed = await requests.inject(cost(cwd, "typed"), { task: "task-1" });
    expect(backend.describe(typed.request)?.forTask).toBeUndefined();
  });

  it("checks the field set with the run, and names a field set it does not take", async () => {
    const cwd = project(spend(GOOD));
    const { requests } = await owner();
    const run = { env: cost(cwd, "x").env, argv: cost(cwd, "x").argv, cwd };
    expect(await requests.check({ ...run, result: COST })).toMatchObject({ decision: "ask" });
    expect(
      await requests.check({
        ...run,
        result: { type: "object", required: ["note"], properties: { note: { type: "string" } } },
      }),
    ).toEqual({ problem: "result" });
  });
});
