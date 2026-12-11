import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CURSOR_AGENT_PROVIDER_ID } from "@shared/cursorAgent";
import { type PlacedEventRecord, type PlacedSpec, workRequests } from "@shared/work";
import { WORK_SAVE_ORDER } from "@shared/workUpdate";
import { expect, it } from "vitest";
import { grokInspectReport } from "../../../tests/helpers/grokInspect";
import type { GrokScenario } from "../../../tests/helpers/grokStandIn";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { startComputerAccounts } from "../helper/accounts";
import { bindHere, ownAccounts } from "../helper/conversations";
import { PlacedTasks } from "../helper/placedTasks";
import { SessionHost } from "../helper/sessionHost";
import { CURSOR_AGENT_ON_COMPUTERS } from "./placedContract";

/**
 * Intent: the maintainer's review of the Cursor backend (outside request
 * #379) - a computer that runs work signs in to Cursor through its own Grok
 * Build and runs Cursor crewmates on that sign-in, as it does Antigravity's,
 * and only for a home that lists `cursor-agent-on-computers`. The account
 * owner is the one every computer builds (`createOwnAccounts`), and the
 * stand-in (`tests/helpers/grokStandIn.ts`) plays Grok Build's sign-in and
 * conversations as real child processes; no Cursor sign-in is used.
 */

const STAND_IN = join(import.meta.dirname, "../../../tests/helpers/grokStandIn.ts");
const OPUS = { id: "claude-opus-5-5", name: "Claude Opus 5.5" };
/** The program's own words around Cursor's page, with placeholder ids (`cursorAgentAuth.integration.test.ts`). */
const LOGIN_WORDS =
  "Open this URL in a browser to sign in:\n\n  https://cursor.com/api/auth/login?redirect_uri=%2FloginDeepControl%3Fchallenge%3Dexample-challenge%26uuid%3D00000000-0000-0000-0000-000000000000&force_authkit=1\n\nWaiting for the sign-in to finish...\n";

it("signs in and runs a Cursor crewmate on that computer's own Grok Build, only for a home that lists the Cursor change", async () => {
  const root = scratchDir("infinitary-placed-cursor-");
  const personHome = join(root, "person");
  mkdirSync(personHome);
  const scenarioPath = join(root, "scenario.json");
  const logPath = join(root, "grok-log.jsonl");
  const scenario: GrokScenario = {
    login: { stderr: LOGIN_WORDS, exit: 0 },
    inspect: {
      report: grokInspectReport("inspect-isolated", { cwd: join(root, "work"), personHome }),
    },
    models: [OPUS],
    currentModel: OPUS.id,
    turns: [[{ wait: "cancel" }]],
  };
  writeFileSync(scenarioPath, JSON.stringify(scenario));
  writeFileSync(logPath, "");
  const accounts = await startComputerAccounts({
    dataDir: root,
    clock: false,
    onAllowance: () => {},
    cursorAgent: {
      program: () => ({ command: process.execPath, args: [STAND_IN, scenarioPath, logPath] }),
      home: personHome,
    },
  });
  let compatible = false;
  const events: PlacedEventRecord[] = [];
  const tasks = new PlacedTasks(root);
  const host = new SessionHost({
    tasks,
    homeChanges: () => (compatible ? [CURSOR_AGENT_ON_COMPUTERS] : []),
    factories: { "cursor-agent": accounts.cursorAgentSessions },
    bind: (binding) => bindHere(binding, accounts),
    accounts: ownAccounts(
      async () => accounts,
      () => {},
    ),
    ask: async (channel, args) => {
      if (channel !== "inf:work:events") throw new Error(`Unexpected helper request: ${channel}`);
      const [{ events: batch }] = workRequests["inf:work:events"].request.parse(args);
      if (!compatible && batch.some(({ event }) => event.type === "turn_ended"))
        throw new Error("The old home cannot read a Cursor conversation's state.");
      events.push(...batch);
      const last = batch.at(-1)?.seq ?? 0;
      return { kept: last, through: last };
    },
  });
  const task = "print-proof";
  const spec: PlacedSpec = {
    binding: { backend: "cursor-agent" },
    model: { provider: CURSOR_AGENT_PROVIDER_ID, id: OPUS.id },
    thinking: { level: "medium" },
    instructions: "Check the print alignment.",
    tools: [],
  };
  const open = (orderId: string, reattach = false) =>
    host.answer("inf:session:open", [
      { orderId, task, spec: { ...spec, ...(reattach ? { reattach } : {}) } },
    ]);
  const log = () =>
    readFileSync(logPath, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  try {
    expect(accounts.providers().map((provider) => provider.id)).toContain(CURSOR_AGENT_PROVIDER_ID);
    compatible = true;
    await expect(open("missing")).rejects.toThrow(/not signed in to Cursor/);
    const opened: string[] = [];
    const account = await accounts.vault.add(CURSOR_AGENT_PROVIDER_ID, "oauth", {
      prompt: async () => {
        throw new Error("The Cursor sign-in asks nothing.");
      },
      openExternal: async (url) => {
        opened.push(url);
      },
      notify: () => {},
      signal: new AbortController().signal,
    });
    const binding = accounts.vault.binding(account.id);
    expect(binding.via).toBe("cursor-agent-folder");
    const home = binding.via === "cursor-agent-folder" ? binding.home : "";
    expect(existsSync(join(home, ".grok", "auth.json"))).toBe(true);
    expect(opened).toEqual([expect.stringMatching(/^https:\/\/cursor\.com\/api\/auth\/login\?/)]);

    compatible = false;
    await expect(open("older-home")).rejects.toThrow(/update the first mate/i);
    expect(
      log().filter((entry) => Array.isArray(entry.args) && entry.args.includes("stdio")),
    ).toEqual([]);
    compatible = true;
    const first = await open("open");
    expect(first).toMatchObject({ state: { backend: "cursor-agent", accountId: account.id } });
    await host.answer("inf:session:prompt", [
      { orderId: "prompt", task, text: "Check the footer alignment." },
    ]);
    await expect.poll(() => log().some((entry) => entry.method === "session/prompt")).toBe(true);
    const agentStart = log().find(
      (entry) => Array.isArray(entry.args) && (entry.args as string[]).includes("stdio"),
    ) as { env: Record<string, unknown> } | undefined;
    expect(agentStart?.env.GROK_HOME).toBe(join(home, ".grok"));

    compatible = false;
    expect(await open("older-reattach", true)).toEqual({ needsOpen: true });
    await expect(host.answer(WORK_SAVE_ORDER, [])).rejects.toThrow(/update the first mate/i);
    await host.answer("inf:session:abort", [{ orderId: "stop", task }]);
    await expect
      .poll(() => tasks.outbox(task, 0).find(({ event }) => event.type === "turn_ended")?.seq)
      .toEqual(expect.any(Number));
    expect(events.some(({ event }) => event.type === "turn_ended")).toBe(false);
    compatible = true;
    host.reached();
    await expect
      .poll(() => events.filter(({ event }) => event.type === "turn_ended"))
      .toHaveLength(1);
    expect(events.map(({ seq }) => seq)).toEqual(events.map((_, index) => index + 1));
  } finally {
    await host.close();
    accounts.close();
  }
});
