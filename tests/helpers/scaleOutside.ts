import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { encodeClaudeProjectDir } from "@core/claude/claudeTranscript";
import { homeSetAsideWords } from "@core/homeMove/outsideWordsSetAsideHome";
import { hostEnv } from "@core/hostEnv";
import {
  ClaudeFiles,
  FIRSTMATE_READER,
  IntegrationSettingsStore,
  IntegrationsService,
  mcpIntegration,
  OutsideReads,
  SavedOutsideData,
} from "@core/integrations";
import { McpServerStore } from "@core/integrations/providers/mcp/store";
import type { AppPaths } from "@core/paths";
import { LOCAL_MACHINE_ID } from "@core/session/session";
import type { AppDatabase } from "@core/storage/db";
import { TaskSessionStore } from "@core/storage/taskSessionStore";
import type { TaskService } from "@core/tasks/taskService";
import { atUtilityQos } from "@core/utilityQos";
import { fencedAnswer } from "@shared/outsideData";
import {
  LEFT_CLAUDE_WORDS_CHANGE,
  type MovedConversation,
  SET_ASIDE_WORDS_CHANGE,
} from "@shared/outsideWordsSetAside";
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import { expect, vi } from "vitest";
import type { scaleMeter } from "./scaleWork";
import { seedOutsideCensus } from "./statementCheck";

type Meter = ReturnType<typeof scaleMeter>;

// INF-14977: the server's saved tool descriptions alone are enough to build
// its catalog. No program, network call or account belongs in a list read.
export async function measureTracker(
  { measure, payload, catalogs }: Meter,
  paths: AppPaths,
  large: boolean,
) {
  const root = join(paths.userData, "integrations");
  const tools = [
    "issue",
    "project",
    "comment",
    "label",
    "milestone",
    "sprint",
    "board",
    "epic",
  ].flatMap((record) =>
    ["list", "get", "create", "update", "delete"].flatMap((verb) =>
      Array.from({ length: large ? 7 : 1 }, (_, area) => {
        const tool = `${verb}_${record}_${area}`;
        return {
          tool,
          action: tool,
          readOnly: verb === "list" || verb === "get",
          schema: { type: "object", properties: { id: { type: "string" } } },
        };
      }),
    ),
  );
  new McpServerStore(root).write([
    {
      id: "mcp-tracker",
      name: "Tracker",
      runs: "./tracker-mcp",
      health: "ok",
      tools,
      resources: [],
      subscribe: false,
    },
  ]);
  const binding = mcpIntegration({
    root,
    env: () => hostEnv(),
    belowUi: atUtilityQos,
    cwd: () => root,
    version: "0.0.0-test",
    changed: () => {},
  });
  const service = new IntegrationsService({
    bindings: [binding],
    store: new IntegrationSettingsStore(root),
  });
  const builds = vi.spyOn(binding, "connections");
  try {
    let revision: string | undefined;
    await measure("MCP settings", () => {
      const view = service.view();
      revision = view.integrations[0]?.runsRevision;
      catalogs(builds.mock.calls.length);
      payload(view);
      return view.integrations[0]!.actions.length;
    });
    builds.mockClear();
    await measure("MCP rule click", () => {
      const view = service.setRule("mcp-tracker", "create_issue_0", true, revision);
      const actions = view.integrations[0]!.actions;
      expect(actions).toHaveLength(tools.length);
      expect(actions.filter((a) => a.rule === "allow").map((a) => a.name)).toEqual([
        "create_issue_0",
      ]);
      catalogs(builds.mock.calls.length);
      payload(view);
      return actions.length;
    });
    builds.mockClear();
    await measure("crew integration list", async () => {
      const list = await service.forTask("running-0").list();
      const tracker = list.find((row) => row.name === "Tracker");
      expect(tracker?.actions).toHaveLength(tools.length);
      catalogs(builds.mock.calls.length);
      payload(list);
      return tools.length;
    });
  } finally {
    builds.mockRestore();
  }
}

// INF-14728: one pass, two due conversations and many sessions, including
// a copy outside the first login. The sweep must really find and edit it.
export async function measureLogins(
  { measure, catalogs }: Meter,
  paths: AppPaths,
  tasks: TaskService,
  large: boolean,
) {
  const logins = Array.from({ length: large ? 3 : 1 }, (_, n) =>
    join(paths.userData, `.claude-infinitary-${n}`),
  );
  const uuid = (n: number) => `${n.toString(16).padStart(8, "0")}-1ae0-4fc3-b4e1-3c8a17807411`;
  const sessions = Array.from({ length: large ? 61 : 2 }, (_, i) => uuid(i));
  const at = Date.now() - 31 * 86400000;
  const reads = new OutsideReads(join(paths.userData, "integrations"));
  reads.note(FIRSTMATE_READER, at);
  reads.note("running-0", at);
  const text = "Invoice 2214 for the October shoot, from Lena";
  const content = fencedAnswer(text, { label: "google-data", value: "6b1f0c9e2a4d7385", at });
  const line = JSON.stringify({
    type: "user",
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "toolu_01", content, is_error: false }],
    },
    sessionId: sessions[0],
    timestamp: new Date(at).toISOString(),
  });
  const files = logins.map((login, index) => {
    const project = join(
      login,
      "projects",
      encodeClaudeProjectDir(join(paths.userData, "worktrees", `task-${index}`)),
    );
    mkdirSync(project, { recursive: true });
    const file = join(project, `${sessions[0]}.jsonl`);
    writeFileSync(file, `${line}\n`);
    return file;
  });
  const logged: string[] = [];
  const saved = new SavedOutsideData({
    paths,
    reads,
    task: (id) => tasks.get(id),
    tasks: () => tasks.listLive(),
    kept: () => [{ label: "google-data", what: "Google content", days: 30 }],
    legacy: () => [],
    claudeConfigDirs: () => logins,
    firstmateClaudeSessions: () => sessions,
    conversations: { busy: () => false, release: async () => true, held: () => false },
    placed: async () => "gone",
    runs: { rewrite: () => 0 },
    inbox: { rewrite: () => 0 },
    now: () => Date.now(),
    log: (line) => logged.push(line),
  });
  const builds = vi.spyOn(ClaudeFiles, "list");
  try {
    await measure("outside data sweep", async () => {
      await saved.sweep();
      catalogs(builds.mock.calls.length);
      return files.length;
    });
    expect(builds).toHaveBeenCalledExactlyOnceWith(logins);
    for (const file of files) expect(readFileSync(file, "utf8")).not.toContain(text);
    // Every copy is the live first mate conversation's own transcript, so the
    // sweep lets go of it once and says so; any other line is a failure.
    expect(logged).toEqual([
      `[outside-data] ${FIRSTMATE_READER}: let go of its conversation to rewrite ${files.length} of its files (${files.length} due)`,
    ]);
  } finally {
    builds.mockRestore();
  }
}

/** The closed tasks that ran on the work computer before the home. */
const MOVED = 3;

// INF-18567: each hour's pass over what moved tasks left in the Claude
// client's files, a few of them among closed tasks that never moved.
export async function measureMoved(
  { measure }: Meter,
  paths: AppPaths,
  db: AppDatabase,
  tasks: TaskService,
  closed: number,
  workComputer: string,
) {
  const sessions = new TaskSessionStore(db);
  const ran = (index: number, stay: number, device: string) => {
    const conversation = `${index.toString(16).padStart(8, "0")}-1ae0-4fc3-b4e1-3c8a1780741${stay}`;
    sessions.record(`closed-${index}`, {
      conversation,
      resume_token: conversation,
      file: `${conversation}.jsonl`,
      computer: null,
      device_id: device,
      provider: CLAUDE_PROVIDER_ID,
      model: "claude-opus-5",
      account_id: null,
      opened_at: Date.now(),
      last_at: Date.now(),
      began: "start",
    });
  };
  seedOutsideCensus(
    db,
    db.transaction(() => {
      for (let index = 0; index < MOVED; index += 1) ran(index, 0, workComputer);
      for (let index = 0; index < closed; index += 1) ran(index, 1, LOCAL_MACHINE_ID);
    }),
  );
  let named: readonly MovedConversation[] = [];
  const setAside = homeSetAsideWords(
    paths.userData,
    {
      inReach: () => true,
      version: () => ({
        contract: "1.0.0",
        takesWork: true,
        changes: [SET_ASIDE_WORDS_CHANGE, LEFT_CLAUDE_WORDS_CHANGE],
      }),
      ask: async (_deviceId, _channel, args) => {
        [{ left: named }] = args as [{ left: MovedConversation[] }];
        return { tasks: [] };
      },
    },
    { list: () => [{ id: workComputer, kind: "work", name: "Work computer" }] },
    () => Date.now(),
    { terminalFolder: () => join(paths.userData, ".claude") },
    tasks,
  );
  await measure("moved tasks' conversations", async () => {
    await setAside.sweep({
      kinds: [{ label: "google-data", until: Date.now(), note: "[Google content deleted]" }],
      legacy: [],
    });
    return MOVED;
  });
  expect(named).toHaveLength(2 * MOVED);
}
