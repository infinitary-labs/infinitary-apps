import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { sdkBundledClaudeClient, writeMockClaudeClient } from "../../../tests/e2e/mockClaudeClient";
import {
  answerText,
  beginAnthropicStream,
  finishAnthropicStream,
  type StubApi,
  type StubRequest,
  startStubApi,
  writeAnthropicToolUse,
} from "../../../tests/helpers/anthropicDialect";
import { crewmateToolDelegate } from "../../../tests/helpers/crewmateToolDelegate";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { crewmateSessionSpec } from "../orchestrator/crewSession";
import { appPathsFor, crewmateSessionsDir } from "../paths";
import { LOCAL_MACHINE_ID, type SessionEvent } from "../session/session";
import { SessionRecordStore } from "../storage/sessionRecordStore";
import { resolveClaudeExecutable } from "./claudeCli";
import { CLAUDE_MODEL_PROVIDER } from "./claudeQueryCore";
import { resetStoreLeasesForTest } from "./claudeStoreLease";
import { createClaudeSessionFactory } from "./session";

/**
 * The order of a crewmate's tool events on the client the product would run
 * (the installed one, else the SDK's own), boxed (`tests/e2e/mockClaudeClient.ts`
 * turn mode) against a local stub API: no sign-in, nothing billed. The quiet
 * note lists a call as open from its `tool_start` until its `tool_end`, so a
 * call whose end the app does not hear stays listed after it returned. The
 * crewmate here binds the app's own tools, so the client asks the app's
 * post-batch hook between a result and its next request, and the stub holds
 * its answer to that next request, as a model that goes quiet after a result
 * does: every end must be heard while the model is silent. Measured on the
 * installed 2.1.292 client with two instant commands and an app tool in one
 * response: each start comes once, before its result, and each end is heard
 * before the model's next answer, in any order among parallel calls.
 */
vi.setConfig({ testTimeout: 15_000 });

const MODEL = "claude-haiku-4-5";
const CREWMATE = "You are a crewmate";
/** Most of the test's limit: the client's own start counts against it, and the loop leaves at the third end. */
const HELD_MS = 12_000;

let api: StubApi;
beforeAll(async () => {
  api = await startStubApi((body) => JSON.stringify(body.system ?? "").includes(CREWMATE));
});
afterAll(async () => {
  await api.close();
});
const stores: SessionRecordStore[] = [];
afterEach(async () => {
  resetStoreLeasesForTest();
  await Promise.all(stores.splice(0).map((store) => store.flushed()));
});

/** Two instant commands and one app tool, then, once released, the answer. */
function callsThenHeldAnswer(release: Promise<void>): void {
  const first = api.requests.length;
  api.answer((request: StubRequest, res: ServerResponse) => {
    if (request.n - first - 1 === 0) {
      const noted = request.body.tools?.find((tool) => tool.name.endsWith("note_progress"))?.name;
      beginAnthropicStream(res, 42, request.n);
      writeAnthropicToolUse(res, 0, {
        id: "toolu_bash_a",
        name: "Bash",
        args: { command: "true", description: "Return at once" },
      });
      writeAnthropicToolUse(res, 1, {
        id: "toolu_bash_b",
        name: "Bash",
        args: { command: "true", description: "Return at once again" },
      });
      writeAnthropicToolUse(res, 2, {
        id: "toolu_note",
        name: noted ?? "note_progress",
        args: { text: "Ran the commands." },
      });
      finishAnthropicStream(res, "tool_use", 7);
      return;
    }
    void release.then(() => answerText(request, res, "Done."));
  });
}

describe("the order of a crewmate's tool events on the client the product runs", () => {
  it("hears every end before the model answers the request that carries the results", async () => {
    const home = scratchDir("infinitary-claude-order-home-");
    const client = resolveClaudeExecutable() ?? sdkBundledClaudeClient();
    const stub = writeMockClaudeClient(home, {
      turns: { baseUrl: api.url, credential: "subscription", maxRetries: 0, client },
    });
    const cwd = join(home, "worktrees", "repo");
    mkdirSync(cwd, { recursive: true });
    execFileSync("git", ["init", "-q", cwd]);
    const paths = appPathsFor(scratchDir("infinitary-claude-order-app-"));
    const store = new SessionRecordStore(crewmateSessionsDir(paths, "task-1"));
    stores.push(store);
    const env = { PATH: process.env.PATH ?? "", HOME: home, INFINITARY_CLAUDE_CLI: stub };
    const factory = createClaudeSessionFactory({
      configDir: join(home, ".claude"),
      env: () => env,
      clock: { now: () => Date.now(), register: () => () => {} },
      log: () => {},
      records: () => store,
    });
    const { calls: _calls, ...delegate } = crewmateToolDelegate();
    const spec = crewmateSessionSpec(
      paths,
      {
        ...delegate,
        machineId: LOCAL_MACHINE_ID,
        taskId: "task-1",
        cwd,
        model: { provider: CLAUDE_MODEL_PROVIDER, id: MODEL },
      },
      { backend: "claude", accountId: "acct_claude" },
    );

    let release!: () => void;
    callsThenHeldAnswer(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    const session = await factory.open(spec);
    const events: SessionEvent[] = [];
    session.subscribe((event) => events.push(event));
    const entries = () =>
      events.flatMap((event) =>
        event.type === "tool_start" || event.type === "tool_end"
          ? [`${event.type}:${event.callId}`]
          : [],
      );
    try {
      const turn = session.prompt("Run the quick commands.");
      const deadline = Date.now() + HELD_MS;
      while (
        Date.now() < deadline &&
        entries().filter((entry) => entry.startsWith("tool_end:")).length < 3
      )
        await new Promise((resolve) => setTimeout(resolve, 50));
      const heard = entries();
      release();
      await turn;
      for (const id of ["toolu_bash_a", "toolu_bash_b", "toolu_note"]) {
        expect(heard.filter((entry) => entry === `tool_start:${id}`)).toHaveLength(1);
        expect(heard.filter((entry) => entry === `tool_end:${id}`)).toHaveLength(1);
        expect(heard.indexOf(`tool_start:${id}`)).toBeLessThan(heard.indexOf(`tool_end:${id}`));
      }
      // Opt-in evidence of the order heard, credential-free.
      const out = process.env.INFINITARY_CLAUDE_ORDER_OUT;
      if (out) writeFileSync(out, JSON.stringify({ client, heard }, null, 1));
    } finally {
      release();
      session.dispose();
      await session.closed();
      await store.flushed();
    }
  });
});
