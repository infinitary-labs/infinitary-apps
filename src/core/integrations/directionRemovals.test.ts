import type { SignInKind } from "@shared/forgeKinds";
import { describe, expect, it } from "vitest";
import { removes } from "./directionPass";
import { DISCORD_ACTIONS } from "./providers/discord/discordActions";
import { githubIntegration } from "./providers/github";
import { CALENDAR_ACTIONS } from "./providers/google/calendar";
import { CHAT_ACTIONS } from "./providers/google/chat";
import { DOCS_ACTIONS } from "./providers/google/docs";
import { DRIVE_ACTIONS } from "./providers/google/drive";
import { GMAIL_ACTIONS } from "./providers/google/gmail";
import { SHEETS_ACTIONS } from "./providers/google/sheets";
import { actionsOf, type McpKnownService, savedLists } from "./providers/mcp/mcpActions";
import type { McpSavedServer } from "./providers/mcp/store";

/**
 * "No deletion" on the real actions (docs/integrations.md, "A direction as
 * the yes"): every change and send the built-in services declare, each with
 * inputs that delete and inputs that do not, and what an MCP server's tools
 * become, Slack's and X's included. Whether an input deletes is
 * written out here by hand, never read from the declaration; `directionPass.bounded.test.ts`
 * holds that nothing marked as deleting passes.
 */

const FORGES = {
  GitHub: ["github", "github.com"],
  GitLab: ["gitlab", "gitlab.com"],
  Bitbucket: ["bitbucket", "bitbucket.org"],
  "Bitbucket Data Center": ["bitbucket", "bitbucket.example.com"],
} as const satisfies Record<string, readonly [SignInKind, string]>;

/** One forge's real actions, as its binding hands them out for a signed-in account. */
function forgeActions([kind, host]: readonly [SignInKind, string]) {
  const unreached = () => Promise.reject(new Error("no call runs in this test"));
  const binding = githubIntegration(
    {
      signIns: {
        stateOf: () => "ok",
        loginOf: () => "ada",
        checkNow: async () => {},
        signOut: () => {},
      },
      gateway: {
        read: unreached,
        readAsSeat: unreached,
        write: unreached,
        writeAsSeat: unreached,
      },
    },
    { host, id: kind, name: kind, label: kind, kind },
  );
  return binding.connections().flatMap((connection) => connection.actions);
}

const SERVICES = {
  Gmail: GMAIL_ACTIONS,
  Calendar: CALENDAR_ACTIONS,
  Docs: DOCS_ACTIONS,
  Sheets: SHEETS_ACTIONS,
  Drive: DRIVE_ACTIONS,
  Chat: CHAT_ACTIONS,
  Discord: DISCORD_ACTIONS,
  ...Object.fromEntries(Object.entries(FORGES).map(([name, at]) => [name, forgeActions(at)])),
};

const mail = { to: ["lena@ortiz-studio.com"], subject: "Rates", body: "Our rates." };
const start = { dateTime: "2026-10-23T09:00:00-07:00" };
const end = { dateTime: "2026-10-23T10:00:00-07:00" };
const at = { channel: "111111111111111111", message: "222222222222222222" };
const commit = (action: string) =>
  JSON.stringify({ branch: "b", commit_message: "c", actions: [{ action, file_path: "a" }] });

/** Each change and send: inputs that delete nothing, and inputs that do or may. */
const TABLE: Record<string, { keeps: unknown[]; deletes: unknown[] }> = {
  "Gmail label_message": {
    keeps: [
      { id: "m1", add: ["Receipts"] },
      { id: "m1", remove: ["INBOX"] },
      { id: "m1", add: ["Spam reports"], remove: ["UNREAD"] },
      { id: "m1", remove: ["SPAM"] },
    ],
    deletes: [
      { id: "m1", add: ["TRASH"] },
      { id: "m1", add: ["Spam"] },
      { id: "m1", add: ["Receipts", " trash "], remove: ["INBOX"] },
    ],
  },
  "Gmail draft_message": { keeps: [mail], deletes: [] },
  "Gmail send_message": { keeps: [mail, { ...mail, reply_to: "m1" }], deletes: [] },
  "Calendar create_event": {
    keeps: [
      { event: { summary: "Focus", start, end } },
      { event: { summary: "Focus", start, end, description: "", attendees: [] } },
    ],
    deletes: [],
  },
  "Calendar update_event": {
    keeps: [
      { id: "e1", changes: { start, end } },
      { id: "e1", changes: { location: "Studio", attendees: [{ email: "max@ortiz.example" }] } },
    ],
    deletes: [
      { id: "e1", changes: { description: "" } },
      { id: "e1", changes: { location: "" } },
      { id: "e1", changes: { attendees: [] } },
      { id: "e1", changes: { summary: "Focus", attendees: [] } },
    ],
  },
  "Docs create_document": { keeps: [{ title: "Notes", text: "One." }], deletes: [] },
  "Docs append_to_document": { keeps: [{ id: "d1", text: "Two." }], deletes: [] },
  "Docs replace_in_document": {
    keeps: [{ id: "d1", find: "old", replace: "new" }],
    deletes: [{ id: "d1", find: "old", replace: "" }],
  },
  "Sheets create_spreadsheet": { keeps: [{ title: "Budget", rows: [["a", ""]] }], deletes: [] },
  "Sheets update_cells": {
    keeps: [{ id: "s1", range: "A1:B1", rows: [["a", null, 0, false]] }],
    deletes: [
      { id: "s1", range: "A1", rows: [[""]] },
      { id: "s1", range: "A1:B2", rows: [["a"], ["b", ""]] },
    ],
  },
  "Sheets append_rows": { keeps: [{ id: "s1", tab: "Budget", rows: [["a", ""]] }], deletes: [] },
  "Chat send_chat_message": {
    keeps: [{ person: "lena@ortiz-studio.com", text: "Hi" }],
    deletes: [],
  },
  "Discord send_message": { keeps: [{ channel: at.channel, content: "Hi" }], deletes: [] },
  "Discord start_thread": { keeps: [{ channel: at.channel, name: "Plans" }], deletes: [] },
  "Discord add_reaction": { keeps: [{ ...at, emoji: "👍" }], deletes: [] },
  "Discord edit_message": { keeps: [{ ...at, content: "Hi again" }], deletes: [] },
  "Discord delete_message": { keeps: [], deletes: [at] },
  "GitHub write": {
    keeps: [
      { method: "POST", path: "/repos/octo/meter/issues", body: '{"title":"One"}' },
      { method: "PUT", path: "/repos/octo/meter/contents/a.txt", body: "{}" },
    ],
    deletes: [
      { method: "DELETE", path: "/repos/octo/meter/contents/a.txt" },
      { method: "DELETE", path: "/repos/octo/meter" },
      // May drop commits, or is nothing the app knows.
      { method: "PATCH", path: "/repos/octo/meter/git/refs/heads/a", body: '{"force":true}' },
      { method: "PATCH", path: "/repos/octo/meter", body: '{"archived":true}' },
      { method: "POST", path: "/user/repos", body: "{}" },
    ],
  },
  "GitLab write": {
    keeps: [
      { method: "POST", path: "/projects/octo%2Fmeter/issues", body: '{"title":"One"}' },
      { method: "POST", path: "/projects/9/repository/commits", body: commit("update") },
    ],
    deletes: [
      { method: "DELETE", path: "/projects/octo%2Fmeter/issues/1" },
      { method: "POST", path: "/projects/9/repository/commits", body: commit("delete") },
      { method: "POST", path: "/projects/9/repository/commits", body: commit("move") },
    ],
  },
  "Bitbucket write": {
    keeps: [{ method: "POST", path: "/repositories/octo/meter/issues", body: "{}" }],
    deletes: [
      { method: "DELETE", path: "/repositories/octo/meter/refs/branches/a" },
      { method: "PUT", path: "/repositories/octo/meter", body: "{}" },
    ],
  },
  "Bitbucket Data Center write": {
    keeps: [{ method: "POST", path: "/rest/api/latest/projects/OCTO/repos/meter/pull-requests" }],
    deletes: [
      { method: "DELETE", path: "/rest/api/latest/projects/OCTO/repos/meter/pull-requests/1" },
      { method: "DELETE", path: "/rest/branch-utils/latest/projects/OCTO/repos/meter/branches" },
    ],
  },
};

const changing = Object.entries(SERVICES).flatMap(([service, actions]) =>
  actions
    .filter((action) => action.effect !== "reads")
    .map((action) => ({ name: `${service} ${action.name}`, action })),
);

describe("what each built-in action says it deletes", () => {
  it("covers every change and send of every built-in service", () => {
    expect(changing.map((one) => one.name).sort()).toEqual(Object.keys(TABLE).sort());
  });

  it.each(changing)(
    "$name: a direction passes only inputs that delete nothing",
    ({ name, action }) => {
      const { keeps = [], deletes = [] } = TABLE[name] ?? {};
      const read = (input: unknown) => {
        // Each input is one the action takes, read as a call's is.
        const parsed = action.input.safeParse(input);
        expect(parsed.error, JSON.stringify(input)).toBeUndefined();
        return removes(action, parsed.data);
      };
      for (const input of keeps) expect(read(input), JSON.stringify(input)).toBe(false);
      for (const input of deletes) expect(read(input), JSON.stringify(input)).toBe(true);
    },
  );
});

/** A tool as its server lists it, marked as deleting, as not, or not at all. */
type Marked = { server?: McpKnownService; tool: string; mark?: boolean; deletes: boolean };

const TOOLS: Marked[] = [
  // The app's own table says what these do, whatever the server leaves unsaid.
  { server: "slack", tool: "slack_send_message", deletes: false },
  { server: "slack", tool: "slack_schedule_message", deletes: false },
  { server: "slack", tool: "slack_complete_file_upload", deletes: false },
  { server: "x", tool: "createPosts", deletes: false },
  { server: "slack", tool: "slack_send_message", mark: true, deletes: true },
  // A tool the table does not name rests on the server's mark, and one with none may delete.
  { server: "slack", tool: "slack_delete_message", deletes: true },
  { server: "slack", tool: "slack_update_canvas", deletes: true },
  { server: "slack", tool: "slack_update_canvas", mark: true, deletes: true },
  { server: "slack", tool: "slack_add_reaction", mark: false, deletes: false },
  { tool: "add_note", deletes: true },
  { tool: "add_note", mark: true, deletes: true },
  { tool: "add_note", mark: false, deletes: false },
  // Slack's table speaks for Slack's own address alone.
  { tool: "slack_send_message", deletes: true },
];

describe("what an MCP server's tool says it deletes", () => {
  it.each(TOOLS)(
    "$tool at $server, marked $mark: counts as deleting is $deletes",
    ({ server, tool, mark, deletes }) => {
      const lists = savedLists({
        tools: [
          {
            name: tool,
            inputSchema: { type: "object" },
            ...(mark === undefined ? {} : { annotations: { destructiveHint: mark } }),
          },
        ],
        resources: [],
        declared: false,
        subscribe: false,
      });
      const [action] = actionsOf(lists as McpSavedServer, server);
      if (!action) throw new Error(`${tool} is not offered`);
      expect(removes(action, {})).toBe(deletes);
    },
  );
});
