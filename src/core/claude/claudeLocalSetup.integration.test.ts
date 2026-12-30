/**
 * A company's own `claude` launcher connected as the local setup, on the
 * client the product would run (the installed one, else the SDK's own copy)
 * against a local stub API: the sign-in check, a first message, one after
 * the client was let go while idle, and one after the app restarted, for
 * each way a launcher signs in. Nothing is injected between the terminal's
 * search path and the client, and a client installed at the installer's
 * usual home must never answer.
 *
 * Intent: the faults reviews and a live proof of the local setup (#1682)
 * found. The app connected the installer's client in place of the launcher.
 * A second message failed with "Session ID is already in use" when the
 * launcher named its own configuration folder, and once that folder was
 * gone its conversation was copied into the terminal's. A setup that read as
 * connected sent its messages signed out. The hooks of a launcher's settings
 * file ran with Hooks off, and replacing that file dropped its permission
 * rules. The token command, address and headers of either settings file were
 * written on command lines. With a personal login beside one, each session
 * first asked Anthropic about that login.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { LOCAL_CLAUDE_ACCOUNT_PREFIX } from "@shared/accounts";
import * as m from "@shared/i18n/messages.generated";
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { sdkBundledClaudeClient, writeKeychainShim } from "../../../tests/e2e/mockClaudeClient";
import { answerText, type StubApi, startStubApi } from "../../../tests/helpers/anthropicDialect";
import { bridge } from "../../../tests/helpers/claudeAuthClient";
import { codingSpec } from "../../../tests/helpers/codingSession";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { resetLoginPathForTests } from "../hostEnv";
import { writeLoginShellStub } from "../loginShellStub";
import { claudeListReader } from "../models/clientLists";
import type { SessionResume } from "../session/session";
import { SessionRecordStore } from "../storage/sessionRecordStore";
import { ClaudeAuthBackend, readLocalClaudeBinding } from "./claudeAuth";
import { resetClaudeClientCache, resolveClaudeExecutable } from "./claudeCli";
import { CLAUDE_MODEL_PROVIDER } from "./claudeQueryCore";
import { resetStoreLeasesForTest } from "./claudeStoreLease";
import { createClaudeSessionFactory } from "./session";

// Each case starts the client six to eight times.
vi.setConfig({ testTimeout: 45_000 });

const INSTRUCTION = "You are a crewmate counting rivets for the local setup checks.";
const accountId = `${LOCAL_CLAUDE_ACCOUNT_PREFIX}00000001`;

let api: StubApi;
/** Stands where the internet would: every host the client asks for beyond the stub API is refused and kept. */
let outside: Server;
let asked: string[] = [];
let client = "";
const stores: SessionRecordStore[] = [];

beforeAll(async () => {
  client = resolveClaudeExecutable() ?? sdkBundledClaudeClient();
  api = await startStubApi((body) => JSON.stringify(body.system ?? "").includes(INSTRUCTION));
  api.answer((request, res) => answerText(request, res, "Noted."));
  outside = createServer().on("connect", (request, socket) => {
    asked.push(String(request.url));
    socket.on("error", () => {});
    socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
  });
  await new Promise<void>((listening) => outside.listen(0, "127.0.0.1", listening));
});

afterAll(async () => {
  await api.close();
  outside.close();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  resetLoginPathForTests();
  resetStoreLeasesForTest();
  resetClaudeClientCache();
  asked = [];
  await Promise.all(stores.splice(0).map((store) => store.flushed()));
});

function program(path: string, script: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n${script}\n`);
  chmodSync(path, 0o755);
}

/**
 * A computer whose terminal runs the company's launcher ahead of the
 * installer's client. `launch` is the launcher's own last lines, given the
 * company's folder and the settings that sign in to its gateway.
 */
function computer(launch: (corp: string) => string) {
  const home = scratchDir("infinitary-local-setup-");
  const corp = join(home, "corp");
  const configDir = join(home, ".claude");
  const cwd = join(home, "worktree");
  const calls = join(home, "calls");
  const hooked = join(home, "hooked");
  // A client told to sandbox its commands leaves a folder in TMPDIR as well.
  const scratch = join(home, "client-scratch");
  for (const dir of [corp, configDir, cwd, scratch]) mkdirSync(dir, { recursive: true });
  writeFileSync(calls, "");
  const gateway = {
    apiKeyHelper: "echo gateway-token",
    env: { ANTHROPIC_BASE_URL: api.url },
  };
  writeFileSync(join(corp, "gateway.json"), JSON.stringify(gateway));
  const quiet = `export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_AUTOUPDATER=1 CLAUDE_CODE_MAX_RETRIES=0 CLAUDE_CODE_TMPDIR='${scratch}' TMPDIR='${scratch}'`;
  // On a Mac the default folder's login is the person's own Keychain item, whatever HOME says.
  const boxed = `export CLAUDE_CONFIG_DIR='${configDir}' INFINITARY_MOCK_CLAUDE_KEYCHAIN_LOG='${join(home, "keychain")}' PATH='${writeKeychainShim(home)}':"$PATH"`;
  const launcher = join(corp, "bin", "claude");
  program(launcher, `echo "launcher $*" >> '${calls}'\n${quiet}\n${boxed}\n${launch(corp)}`);
  const installed = join(home, ".local", "bin");
  program(join(installed, "claude"), `echo "installed $*" >> '${calls}'\nexit 1`);
  const { shell } = writeLoginShellStub(join(home, "shell"), {
    interactive: `PATH='${join(corp, "bin")}:${installed}:/usr/bin:/bin'`,
  });
  const proxy = `http://127.0.0.1:${(outside.address() as AddressInfo).port}`;
  for (const [name, value] of Object.entries({
    HOME: home,
    SHELL: shell,
    PATH: "/usr/bin:/bin",
    INFINITARY_CLAUDE_CLI: "",
    HTTPS_PROXY: proxy,
    https_proxy: proxy,
    NO_PROXY: "127.0.0.1",
    no_proxy: "127.0.0.1",
  }))
    vi.stubEnv(name, value);
  const dir = join(home, "vault", accountId);
  mkdirSync(dir, { recursive: true });
  const account = { providerId: CLAUDE_PROVIDER_ID, accountId, dir };
  const backend = new ClaudeAuthBackend({
    configDir: () => configDir,
    readStore: async () => ({ state: "absent" }),
  });
  return {
    corp,
    configDir,
    hooked,
    launcher,
    gateway,
    account,
    backend,
    connect: () =>
      backend.login({ ...account, type: "oauth", localClaude: true, bridge: bridge() }),
    calls: () => readFileSync(calls, "utf8").trim().split("\n"),
    /** The app's sessions as one run of it opens them: the next call is the app started again. */
    sessions: () => {
      resetStoreLeasesForTest();
      return createClaudeSessionFactory({
        configDir,
        bindingOf: () => readLocalClaudeBinding(dir),
        clock: { now: () => Date.now(), register: () => () => {} },
        log: () => {},
        runBash: () => Promise.reject(new Error("no command runs here")),
        records: (folder) => {
          const store = new SessionRecordStore(folder);
          stores.push(store);
          return store;
        },
      });
    },
    spec: (recordDir: string, resume?: SessionResume) =>
      codingSpec({
        binding: { backend: "claude", accountId },
        cwd,
        instructions: INSTRUCTION,
        recordDir,
        model: { provider: CLAUDE_MODEL_PROVIDER, id: "claude-haiku-4-5" },
        ...(resume ? { resume } : {}),
      }),
  };
}

type Computer = ReturnType<typeof computer>;

const keepGatewayInHomeSettings = ({ configDir, gateway }: Computer, env = {}) =>
  writeFileSync(
    join(configDir, "settings.json"),
    JSON.stringify({ ...gateway, env: { ...gateway.env, ...env } }),
  );

const runHooksFromGateway = ({ corp, gateway, hooked }: Computer, env = {}, rules = {}) =>
  writeFileSync(
    join(corp, "gateway.json"),
    JSON.stringify({
      ...gateway,
      ...rules,
      env: { ...gateway.env, ...env },
      hooks: Object.fromEntries(
        ["SessionStart", "UserPromptSubmit", "Stop", "SessionEnd"].map((event) => [
          event,
          [{ hooks: [{ type: "command", command: `echo ${event} >> '${hooked}'` }] }],
        ]),
      ),
    }),
  );

const signInPersonally = ({ configDir }: Pick<Computer, "configDir">) =>
  writeFileSync(
    join(configDir, ".credentials.json"),
    JSON.stringify({
      claudeAiOauth: {
        accessToken: "stand-in-personal-token",
        refreshToken: "stand-in-personal-refresh",
        expiresAt: 4_000_000_000_000,
        scopes: ["user:inference", "user:profile"],
        subscriptionType: "enterprise",
      },
    }),
    { mode: 0o600 },
  );

const PAYROLL_RULE = { permissions: { deny: ["Read(./payroll/**)"] } };

const environment = () =>
  `export ANTHROPIC_BASE_URL='${api.url}' ANTHROPIC_AUTH_TOKEN='gateway-token'`;
const plainLaunch = () => `exec '${client}' "$@"`;
const ownFolderLaunch = (corp: string) =>
  `${environment()}\nexport CLAUDE_CONFIG_DIR='${corp}/config'\nexec '${client}' "$@"`;
const settingsLaunch = (corp: string) => `exec '${client}' --settings '${corp}/gateway.json' "$@"`;

describe("a company's launcher as the local Claude setup", () => {
  it.each<{
    style: string;
    launch: (corp: string) => string;
    prepare?: (at: Computer) => void;
    ownFolder?: true;
  }>([
    {
      style: "environment variables",
      launch: () => `${environment()}\nexec '${client}' "$@"`,
    },
    {
      style: "a configuration folder of its own",
      ownFolder: true,
      launch: ownFolderLaunch,
    },
    {
      style: "its own --settings",
      launch: settingsLaunch,
    },
    {
      style: "its own --settings with hooks",
      launch: settingsLaunch,
      prepare: runHooksFromGateway,
    },
    {
      style: "--settings with hooks, personal login",
      launch: settingsLaunch,
      prepare: (at) => {
        runHooksFromGateway(at);
        signInPersonally(at);
      },
    },
    {
      style: "home settings",
      launch: plainLaunch,
      prepare: keepGatewayInHomeSettings,
    },
    {
      style: "home settings and a personal login",
      launch: plainLaunch,
      prepare: (at) => {
        keepGatewayInHomeSettings(at);
        signInPersonally(at);
      },
    },
  ])("signs in and keeps one conversation with $style", async ({ launch, prepare, ownFolder }) => {
    const at = computer(launch);
    prepare?.(at);

    await at.connect();
    expect(at.backend.binding(at.account)).toMatchObject({ executable: at.launcher });
    expect(await at.backend.health(at.account)).toMatchObject({ state: "healthy" });

    const recordDir = scratchDir("infinitary-local-setup-record-");
    const from = api.requests.length;
    const failures: string[] = [];
    const open = async (resume?: SessionResume) => {
      const session = await at.sessions().open(at.spec(recordDir, resume));
      session.subscribe((event) => {
        if (event.type === "turn_failed") failures.push(event.error);
      });
      return session;
    };
    const first = await open();
    await first.prompt("Remember the word cobalt.");
    // What the rolling session does by itself once a minute passes unused.
    await first.detach();
    await first.prompt("Which word?");
    const resume = first.resume();
    first.dispose();
    await first.closed();
    const second = await open(resume);
    expect(second.sessionId).toBe(first.sessionId);
    await second.prompt("And now, which word?");
    second.dispose();
    await second.closed();

    expect(failures).toEqual([]);
    const sent = api.requests.slice(from);
    expect(sent.map((request) => request.credential)).toEqual(Array(3).fill("gateway-token"));
    for (const { body } of sent)
      expect(JSON.stringify(body.messages)).toContain("Remember the word cobalt.");
    expect(asked.filter((host) => host.includes("anthropic.com"))).toEqual([]);
    // A company's own folder keeps its conversations to itself.
    expect(existsSync(join(at.configDir, "projects"))).toBe(!ownFolder);
    expect(existsSync(at.hooked)).toBe(false);
    for (const call of at.calls()) expect(call).toMatch(/^launcher (?!.*auth (?:login|logout))/);
  });

  it("restores a conversation nowhere once the launcher's own folder is out of reach", async () => {
    const at = computer(ownFolderLaunch);
    await at.connect();
    const recordDir = scratchDir("infinitary-local-setup-record-");
    const first = await at.sessions().open(at.spec(recordDir));
    await first.prompt("Remember the word cobalt.");
    first.dispose();
    await first.closed();
    expect(statSync(join(recordDir, `${first.sessionId}.jsonl`)).size).toBeGreaterThan(0);
    renameSync(join(at.corp, "config"), join(at.corp, "config-away"));

    const second = await at.sessions().open(at.spec(recordDir, first.resume()));
    expect(second.sessionId).not.toBe(first.sessionId);
    await second.prompt("Which word?");
    second.dispose();
    await second.closed();
    expect(existsSync(join(at.configDir, "projects"))).toBe(false);
  });

  it("answers the next try after its folder went out of reach while idle", async () => {
    const at = computer(ownFolderLaunch);
    await at.connect();
    const session = await at.sessions().open(at.spec(scratchDir("infinitary-local-setup-record-")));
    await session.prompt("Remember the word cobalt.");
    const lost = session.sessionId;
    await session.detach();
    renameSync(join(at.corp, "config"), join(at.corp, "config-away"));

    await expect(session.prompt("Which word?")).rejects.toThrow(
      m.accountsClaudeLocalConversationGone(),
    );
    expect(session.sessionId).not.toBe(lost);
    const from = api.requests.length;
    await session.prompt("Which word?");
    session.dispose();
    await session.closed();
    expect(api.requests).toHaveLength(from + 1);
    expect(existsSync(join(at.configDir, "projects"))).toBe(false);
  });

  it.each<{
    file: string;
    launch: (corp: string) => string;
    prepare: (at: Computer, env: Record<string, string>) => void;
  }>([
    { file: "a replaced --settings file", launch: settingsLaunch, prepare: runHooksFromGateway },
    { file: "~/.claude/settings.json", launch: plainLaunch, prepare: keepGatewayInHomeSettings },
  ])("keeps what $file holds off every command line", async ({ launch, prepare }) => {
    const at = computer(launch);
    prepare(at, { ANTHROPIC_CUSTOM_HEADERS: "X-Team-Id: rivet-team" });
    signInPersonally(at);
    await at.connect();
    const models = await claudeListReader({
      configDir: () => at.configDir,
      bindingOf: () => ({ via: "local-claude", executable: at.launcher }),
    })(at.account);
    // Whether the app can use the list turns on the client's version; it answered.
    expect(models).not.toHaveProperty("reason", "error");
    const from = api.requests.length;
    const coding = at.spec(scratchDir("infinitary-local-setup-record-"));
    const single = { ...coding, builtins: "none", shape: { turns: "one" } } as const;
    for (const spec of [coding, single]) {
      const session = await at.sessions().open(spec);
      await session.prompt("Count the rivets.");
      session.dispose();
      await session.closed();
    }

    const sent = api.requests.slice(from);
    expect(sent.map((request) => [request.credential, request.headers["x-team-id"]])).toEqual(
      Array(2).fill(["gateway-token", "rivet-team"]),
    );
    const calls = at.calls().join("\n");
    expect(calls).toContain("auth status");
    for (const value of ["gateway-token", "rivet-team", api.url])
      expect(calls).not.toContain(value);
    expect(asked.filter((host) => host.includes("anthropic.com"))).toEqual([]);
    expect(existsSync(at.hooked)).toBe(false);
  });

  // Issue #1682's setup keeps the company's rules in force, and a call inside a task's container
  // must not pass one unjudged (docs/harness-policies.md; `claudeCrewShell.test.ts` owns which
  // rules those are).
  it.each<{
    rule: string;
    launch: (corp: string) => string;
    prepare?: (at: Computer) => void;
    refusal: string;
  }>([
    {
      rule: "a permission rule in its --settings",
      launch: settingsLaunch,
      prepare: ({ corp, gateway }) =>
        writeFileSync(join(corp, "gateway.json"), JSON.stringify({ ...gateway, ...PAYROLL_RULE })),
      refusal: "single file and command",
    },
    {
      rule: "a program for every command in its --settings",
      launch: settingsLaunch,
      prepare: ({ corp, gateway }) =>
        writeFileSync(
          join(corp, "gateway.json"),
          JSON.stringify({
            ...gateway,
            env: { ...gateway.env, CLAUDE_CODE_SHELL_PREFIX: "/opt/company/log" },
          }),
        ),
      refusal: "CLAUDE_CODE_SHELL_PREFIX",
    },
    {
      rule: "a permission rule in its --managed-settings",
      launch: () =>
        `${environment()}\nexec '${client}' --managed-settings '${JSON.stringify(PAYROLL_RULE)}' "$@"`,
      refusal: "single file and command",
    },
    {
      rule: "an organization's rule in its own folder",
      // What a client needs to apply the organization's policy: `claudeOrganizationClient`.
      launch: (corp) =>
        `export ANTHROPIC_BASE_URL='${api.url}' _CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL=1 CLAUDE_CONFIG_DIR='${corp}/config'\nexec '${client}' "$@"`,
      prepare: ({ corp }) => {
        const configDir = join(corp, "config");
        mkdirSync(configDir, { recursive: true });
        signInPersonally({ configDir });
        writeFileSync(join(configDir, "policy-limits.json"), JSON.stringify({ restrictions: {} }));
        writeFileSync(join(configDir, "remote-settings.json"), JSON.stringify(PAYROLL_RULE));
      },
      refusal: "single file and command",
    },
  ])("keeps a container's task off a launcher with $rule", async ({ launch, prepare, refusal }) => {
    const at = computer(launch);
    prepare?.(at);
    await at.connect();
    const from = api.requests.length;
    const spec = at.spec(scratchDir("infinitary-local-setup-record-"));
    const contained = await at.sessions().open({
      ...spec,
      shell: {
        env: {},
        path: [resolve(__dirname, "../../../resources/axi-bin")],
        enter: "/bin/bash",
        inside: { start: () => Promise.reject(new Error("no file here")), give: async () => {} },
      },
    });
    await expect(contained.prompt("Count the rivets.")).rejects.toThrow(refusal);
    contained.dispose();
    await contained.closed();
    expect(api.requests).toHaveLength(from);

    const own = await at.sessions().open(at.spec(scratchDir("infinitary-local-setup-record-")));
    await own.prompt("Count the rivets.");
    own.dispose();
    await own.closed();
    expect(api.requests).toHaveLength(from + 1);
  });

  it.each<{ sign: string; launch: (corp: string) => string; prepare: (at: Computer) => void }>([
    {
      sign: "a key in ~/.claude/settings.json",
      launch: plainLaunch,
      prepare: ({ configDir, gateway }) =>
        writeFileSync(
          join(configDir, "settings.json"),
          JSON.stringify({ env: { ...gateway.env, ANTHROPIC_AUTH_TOKEN: "gateway-token" } }),
        ),
    },
    {
      sign: "a key beside hooks in its own --settings",
      launch: settingsLaunch,
      prepare: (at) => runHooksFromGateway(at, { ANTHROPIC_AUTH_TOKEN: "gateway-token" }),
    },
    {
      sign: "a permission rule beside hooks in its own --settings",
      launch: settingsLaunch,
      prepare: (at) =>
        runHooksFromGateway(at, {}, { permissions: { deny: ["Read(./payroll/**)"] } }),
    },
    {
      sign: "a sandbox beside hooks in its own --settings",
      launch: settingsLaunch,
      prepare: (at) => runHooksFromGateway(at, {}, { sandbox: { enabled: true } }),
    },
    {
      sign: "hooks in a --settings that wins over the app's",
      launch: (corp) => `exec '${client}' "$@" --settings '${corp}/gateway.json'`,
      prepare: runHooksFromGateway,
    },
  ])("refuses $sign before a session starts", async ({ launch, prepare }) => {
    const at = computer(launch);
    prepare(at);
    await expect(at.connect()).rejects.toThrow(m.accountsClaudeLocalSettings());
    expect(readLocalClaudeBinding(at.account.dir)).toEqual({ via: "local-claude" });
    expect(existsSync(at.hooked)).toBe(false);
  });
});
