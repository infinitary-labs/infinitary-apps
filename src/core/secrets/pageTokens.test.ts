import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { SECRET_CHECKED_WORDS } from "@shared/secrets";
import { placedSecretUseAnswerSchema, placedSecretUseInputSchema } from "@shared/workSecrets";
import { decode } from "@toon-format/toon";
import { describe, expect, it } from "vitest";
import { channelFixture, shell } from "../../../tests/helpers/axiChannelFixture";
import { bundleAxiProcess } from "../../../tests/helpers/axiProcessBundle";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { harness } from "../../../tests/helpers/taskBrowserStandIn";
import { BROWSER_COMMAND } from "../browser/commandWords";
import { SecretUsesThere } from "../helper/secretUses";
import { hostEnv } from "../hostEnv";
import { secretAskOf } from "./approvalCard";
import { SecretUsesElsewhere } from "./elsewhere";
import { SecretOffers } from "./offers";
import { ProtectedSecrets } from "./protected";
import { receiptView } from "./receiptView";
import { UseRequesters } from "./requesters";
import { SECRETS_COMMAND, SecretRequests } from "./requests";
import { SecretUseOffers } from "./useOffers";

const { openChannel } = channelFixture(bundleAxiProcess);

const TURNSTILE_SECRET = "0x4AAAAAAA_test_turnstile_secret_key_9999";
const SOLVED_TOKEN = "0.turnstile_fresh_solved_token_abc123xyz";
const sha = (value: string) => createHash("sha256").update(value).digest("hex");

describe("ephemeral browser token handoff to protected Secrets inject", () => {
  it("transfers a freshly solved Turnstile token from task-browser to protected Siteverify without exposing it", async () => {
    const dir = scratchDir("page-tokens-local-");
    const workDir = join(dir, "work");
    mkdirSync(workDir, { recursive: true });
    const h = harness();
    const taskId = "t1";

    const owner = await ProtectedSecrets.open({
      dir: join(dir, "secrets"),
      runsDir: join(dir, "runs"),
      custody: disposableCustody(),
      initialize: true,
      environment: () => hostEnv(),
      authentication: { available: async () => true, confirm: async () => true },
      pageTokens: () => h.browsers.pageTokens,
    });
    await owner.putSecret(
      "turnstile-secret",
      "Turnstile secret key",
      Buffer.from(TURNSTILE_SECRET, "utf8"),
      { discoverable: true },
    );

    const requests = new SecretRequests(owner);
    const channel = await openChannel();
    const browser = h.browsers.forTask(taskId);
    const grant = channel.grant(taskId, {
      browser,
      secrets: {
        list: () => owner.list(),
        receipts: () => requests.receipts(),
        check: (input, _asker, leave) => requests.check(input, { task: taskId }, leave),
        inject: (input) => requests.inject(input, { task: taskId }),
        status: (request) => requests.status(request),
        cancel: (request) => requests.cancel(request),
      },
    });

    // 1. Open login page with solved Turnstile hidden input and bind token via infinitary-browser-axi.
    await browser.navigate({ url: "https://login.example.com/sign-in" });
    Object.assign(h.pages[0]!, {
      hiddenFields: async () => [
        { tag: "input", type: "hidden", name: "cf-turnstile-response", value: SOLVED_TOKEN },
      ],
    });
    const tokenOut = await shell(grant, ["token"], { cwd: workDir }, BROWSER_COMMAND);
    expect(tokenOut.exitCode).toBe(0);
    expect(tokenOut.stdout).not.toContain(SOLVED_TOKEN);
    const parsedToken = decode(tokenOut.stdout) as { token: string; field: string; site: string };
    expect(parsedToken.token).toMatch(/^browser-token:/);
    expect(parsedToken.field).toBe("cf-turnstile-response");
    expect(parsedToken.site).toBe("login.example.com");

    // 2. Pre-check succeeds with both kept secret and browser token; unknown task fails.
    const verifyScript = [
      "const crypto = require('node:crypto');",
      "const h = (v) => crypto.createHash('sha256').update(v || '').digest('hex');",
      "const ok = h(process.env.TURNSTILE_SECRET_KEY) === process.argv[1] && h(process.env.TURNSTILE_TOKEN) === process.argv[2];",
      "process.exit(ok ? 0 : 12);",
    ].join(" ");
    const envArg = JSON.stringify({
      TURNSTILE_SECRET_KEY: "turnstile-secret",
      TURNSTILE_TOKEN: parsedToken.token,
    });
    const checkOut = await shell(
      grant,
      [
        "check",
        "--env",
        envArg,
        "--",
        process.execPath,
        "-e",
        verifyScript,
        sha(TURNSTILE_SECRET),
        sha(SOLVED_TOKEN),
      ],
      { cwd: workDir },
      SECRETS_COMMAND,
    );
    expect(checkOut.exitCode).toBe(0);
    expect(decode(checkOut.stdout)).toMatchObject({ check: { decision: "ask" } });

    // 3. Inject and inspect described metadata + approval card without leaking token value.
    const injectOut = await shell(
      grant,
      [
        "inject",
        "--env",
        envArg,
        "--reason",
        "Verify freshly solved Turnstile token against Siteverify",
        "--id",
        "siteverify-1",
        "--",
        process.execPath,
        "-e",
        verifyScript,
        sha(TURNSTILE_SECRET),
        sha(SOLVED_TOKEN),
      ],
      { cwd: workDir },
      SECRETS_COMMAND,
    );
    expect(injectOut.exitCode).toBe(0);
    expect(injectOut.stdout).not.toContain(SOLVED_TOKEN);
    expect(injectOut.stdout).not.toContain(TURNSTILE_SECRET);
    const injectJson = decode(injectOut.stdout) as { receipt: { request: string; state: string } };
    expect(injectJson.receipt.state).toBe("waiting");

    const described = owner.describe(injectJson.receipt.request);
    expect(described?.tokens).toHaveLength(1);
    expect(described?.tokens?.[0]?.site).toBe("login.example.com");
    expect(JSON.stringify(described)).not.toContain(SOLVED_TOKEN);

    const view = receiptView(
      { protected: owner, requests },
      { request: injectJson.receipt.request, state: "waiting" },
    );
    const ask = secretAskOf(owner, injectJson.receipt.request, taskId);
    expect(ask.tokens).toHaveLength(1);
    expect(view.facts.find((f) => f.name === SECRET_CHECKED_WORDS.secrets)?.value).toContain(
      "Challenge token (cf-turnstile-response on login.example.com)",
    );

    // 4. Approve and verify child process received exact Turnstile secret and solved token (exit 0).
    const pending = requests.pending(injectJson.receipt.request)!;
    const proof = await owner.confirmUse(
      injectJson.receipt.request,
      pending.digest,
      pending.expires,
      "Verify Turnstile token",
    );
    const approved = await requests.approve(injectJson.receipt.request, proof, "ended");
    expect(approved).toMatchObject({ state: "completed", exitCode: 0 });

    // 5. Replaying the consumed token fails pre-check and inject.
    const replayCheck = await shell(
      grant,
      ["check", "--env", envArg, "--", process.execPath, "-e", "process.exit(0)"],
      { cwd: workDir },
      SECRETS_COMMAND,
    );
    expect(decode(replayCheck.stdout)).toMatchObject({ check: { problem: "secret" } });
  });

  it("supports token-only inject (no vault secret) and blocks lasting allow options", async () => {
    const dir = scratchDir("page-tokens-only-");
    const workDir = join(dir, "work");
    mkdirSync(workDir, { recursive: true });
    const h = harness();
    const taskId = "t1";

    const owner = await ProtectedSecrets.open({
      dir: join(dir, "secrets"),
      runsDir: join(dir, "runs"),
      custody: disposableCustody(),
      initialize: true,
      environment: () => hostEnv(),
      authentication: { available: async () => true, confirm: async () => true },
      pageTokens: () => h.browsers.pageTokens,
    });
    const requests = new SecretRequests(owner);
    const browser = h.browsers.forTask(taskId);
    await browser.navigate({ url: "https://login.example.com/sign-in" });
    Object.assign(h.pages[0]!, {
      hiddenFields: async () => [
        { tag: "input", type: "hidden", name: "cf-turnstile-response", value: SOLVED_TOKEN },
      ],
    });
    const bound = await browser.token!({});
    const tokenRef = bound.token!.ref;

    const raised: { title: string; body: string; actions: { kind?: string }[] }[] = [];
    const offers = new SecretOffers({
      now: Date.now,
      say: () => {},
      said: new Map(),
      options: {
        raise: (card) => {
          raised.push({
            title: card.title,
            body: card.body,
            actions: card.actions.map((a) => ({ kind: a.id })),
          });
        },
        changed: () => {},
      },
    });
    const requesters = new UseRequesters();
    const useOffers = new SecretUseOffers({
      now: Date.now,
      owner: () => ({ protected: owner, requests }),
      say: () => {},
      offers,
      requesters,
      options: {
        withdraw: () => {},
        changed: () => {},
      },
    });

    const receipt = await requests.inject(
      {
        id: "token-only",
        reason: "Pass solved token alone",
        env: { TURNSTILE_TOKEN: tokenRef },
        argv: [process.execPath, "-e", "process.exit(process.env.TURNSTILE_TOKEN ? 0 : 1)"],
        cwd: workDir,
      },
      { task: taskId },
    );
    expect(receipt.state).toBe("waiting");
    requesters.heard(receipt, taskId);
    await useOffers.offerUse({ protected: owner, requests }, receipt.request);
    expect(raised).toHaveLength(1);
    expect(raised[0]!.body).toContain("Challenge token (cf-turnstile-response, login.example.com)");
    expect(raised[0]!.body).not.toContain(SOLVED_TOKEN);
    // Token-only runs offer Allow once / Deny only, never lasting vault rules.
    expect([...offers.passes.values()].map((p) => p.kind)).toEqual(["allow-once", "deny"]);

    const pendingOnly = requests.pending(receipt.request)!;
    const proofOnly = await owner.confirmUse(
      receipt.request,
      pendingOnly.digest,
      pendingOnly.expires,
      "Pass solved token alone",
    );
    const approved = await requests.approve(receipt.request, proofOnly, "ended");
    expect(approved).toMatchObject({ state: "completed", exitCode: 0 });
  });

  it("delivers local browser tokens on a work computer without sending the value to the home", async () => {
    const dir = scratchDir("page-tokens-elsewhere-");
    const workDir = join(dir, "work");
    const runsDir = join(dir, "runs");
    mkdirSync(workDir, { recursive: true });
    mkdirSync(runsDir, { recursive: true });
    const h = harness();
    const taskId = "t-remote";
    const computer = { id: "work-1", label: "Build Mac", inPlace: true as const };

    const owner = await ProtectedSecrets.open({
      dir: join(dir, "secrets"),
      runsDir: join(dir, "home-runs"),
      custody: disposableCustody(),
      initialize: true,
      environment: () => hostEnv(),
      authentication: { available: async () => true, confirm: async () => true },
    });
    await owner.putSecret(
      "turnstile-secret",
      "Turnstile secret key",
      Buffer.from(TURNSTILE_SECRET, "utf8"),
      { discoverable: true },
    );
    const requests = new SecretRequests(owner);
    const requesters = new UseRequesters();
    const elsewhere = new SecretUsesElsewhere({
      ready: async () => ({ protected: owner, requests }),
      now: Date.now,
      owner: () => ({ protected: owner, requests }),
      track: (_o, r, t) => requesters.heard(r, t),
      offerUse: async () => {},
      revisable: () => undefined,
      requesters,
    });

    const browser = h.browsers.forTask(taskId);
    await browser.navigate({ url: "https://login.example.com/sign-in" });
    Object.assign(h.pages[0]!, {
      hiddenFields: async () => [
        { tag: "input", type: "hidden", name: "cf-turnstile-response", value: SOLVED_TOKEN },
      ],
    });
    const bound = await browser.token!({});
    const tokenRef = bound.token!.ref;

    const sentInputs: unknown[] = [];
    const there = new SecretUsesThere({
      runsDir,
      environment: () => hostEnv(),
      takesBrowserTokens: () => true,
      pageTokens: () => h.browsers.pageTokens.forTask(taskId),
      home: {
        list: () => owner.list(),
        use: async (input) => {
          sentInputs.push(input);
          const parsed = placedSecretUseInputSchema.parse(input);
          const answer = await elsewhere.elsewhere({ task: taskId, computer }, parsed);
          return placedSecretUseAnswerSchema.parse(answer);
        },
        take: (request) => elsewhere.take({ task: taskId, computer }, request, "call-1"),
      },
    });

    const script = [
      "const crypto = require('node:crypto');",
      "const h = (v) => crypto.createHash('sha256').update(v || '').digest('hex');",
      "const ok = h(process.env.TURNSTILE_SECRET_KEY) === process.argv[1] && h(process.env.TURNSTILE_TOKEN) === process.argv[2];",
      "process.exit(ok ? 0 : 9);",
    ].join(" ");
    const env = {
      TURNSTILE_SECRET_KEY: "turnstile-secret",
      TURNSTILE_TOKEN: tokenRef,
    };
    const check = await there.check({
      env,
      argv: [process.execPath, "-e", script, sha(TURNSTILE_SECRET), sha(SOLVED_TOKEN)],
      cwd: workDir,
    });
    expect(check).toMatchObject({ decision: "ask" });

    const asked = await there.inject({
      id: "remote-siteverify",
      reason: "Verify solved Turnstile token on work computer",
      env,
      argv: [process.execPath, "-e", script, sha(TURNSTILE_SECRET), sha(SOLVED_TOKEN)],
      cwd: workDir,
    });
    expect(asked.state).toBe("waiting");
    // Token value never crossed to the home.
    expect(JSON.stringify(sentInputs)).not.toContain(SOLVED_TOKEN);

    const pendingRemote = requests.pending(asked.request)!;
    const proofRemote = await owner.confirmUse(
      asked.request,
      pendingRemote.digest,
      pendingRemote.expires,
      "Verify solved Turnstile token on work computer",
    );
    const approved = await requests.approve(asked.request, proofRemote, "ended");
    expect(approved?.state).toBe("completed");

    // Wait briefly for `there.follow` to finish launching & reporting `ended`.
    let finalReceipt = await there.status(asked.request);
    for (let i = 0; i < 40 && finalReceipt?.state !== "completed"; i += 1) {
      await new Promise((r) => setTimeout(r, 50));
      finalReceipt = await there.status(asked.request);
    }
    expect(finalReceipt).toMatchObject({ state: "completed", exitCode: 0 });
    expect(h.browsers.pageTokens.forTask(taskId).peek(tokenRef)).toBeUndefined();
  });
});
