import { ACTIONS } from "@shared/actions";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { createAppTools } from "../pi/appTools";
import { IntegrationSettingsStore, IntegrationsService } from ".";
import type { IntegrationActionSpec, IntegrationBinding } from "./binding";

/**
 * Issue #496 and the captain's ask: Settings -> Integrations sets every
 * action of one MCP server in one press ("Every action"). Off actions stay
 * Off, one press writes each record once, and only an action whose rule
 * moves loses a task's "Allow for this task".
 */

const spec = (name: string, effect: IntegrationActionSpec["effect"]): IntegrationActionSpec => ({
  name,
  label: name,
  effect,
  description: `Does ${name}.`,
  input: z.strictObject({}),
});

function fixture(options: { editable?: boolean; extra?: number } = {}) {
  const listed = [
    spec("list_notes", "reads"),
    spec("search_notes", "reads"),
    spec("add_note", "changes"),
    spec("delete_note", "changes"),
    ...Array.from({ length: options.extra ?? 0 }, (_, index) =>
      spec(`tool_${index}`, index % 2 ? "reads" : "changes"),
    ),
  ];
  const store = new IntegrationSettingsStore(scratchDir("infinitary-every-action-"));
  const signedIn = { revision: "1000" };
  const notes: IntegrationBinding = {
    kind: "mcp",
    many: true,
    connections: () => [
      {
        id: "mcp-notes",
        name: "Notes",
        account: "sam",
        health: "ok",
        ...(options.editable ? { runs: "notes-mcp --stdio", canEditRuns: true } : {}),
        signInRevision: signedIn.revision,
        actions: listed,
      },
    ],
    check: async () => {},
    remove: () => {},
    call: async () => ({ text: "" }),
  };
  const files: IntegrationBinding = {
    kind: "github",
    identity: { id: "github", name: "GitHub" },
    connections: () => [
      {
        id: "github",
        name: "GitHub",
        account: "sam",
        health: "ok",
        actions: [spec("read", "reads")],
      },
    ],
    check: async () => {},
    remove: () => {},
    call: async () => ({ text: "[]" }),
  };
  const ruleChanged = vi.fn();
  const service = new IntegrationsService({ bindings: [notes, files], store, ruleChanged });
  const rules = () =>
    Object.fromEntries(
      service
        .view()
        .integrations.find((row) => row.id === "mcp-notes")!
        .actions.map((action) => [action.name, action.rule]),
    );
  const revision = () =>
    service.view().integrations.find((row) => row.id === "mcp-notes")?.runsRevision;
  const ref = () => store.connections()["mcp-notes"]!.ref;
  /** The roster digest of the row as the view draws it now. */
  const seen = () =>
    service.view().integrations.find((row) => row.id === "mcp-notes")?.actionsRevision;
  return { store, service, ruleChanged, rules, revision, ref, seen, listed, signedIn };
}

describe("setting every action of an MCP server at once (issue 496)", () => {
  it("Always allow sets every on action and leaves Off ones off", () => {
    const { service, store, rules, ref, seen } = fixture();
    service.configure("mcp-notes", { actions: { delete_note: false } });
    service.setRules("mcp-notes", "allow", undefined, seen());
    expect(rules()).toEqual({
      list_notes: "allow",
      search_notes: "allow",
      add_note: "allow",
      delete_note: "never",
    });
    expect(Object.keys(store.approvals()[ref()]!).sort()).toEqual([
      "add_note",
      "list_notes",
      "search_notes",
    ]);
    expect(store.read()["mcp-notes"]?.off).toEqual(["delete_note"]);
  });

  it("Asks you clears every approval and keeps Off actions off", () => {
    const { service, store, rules, ref, seen } = fixture();
    service.setRules("mcp-notes", "allow", undefined, seen());
    service.configure("mcp-notes", { actions: { delete_note: false } });
    service.setRules("mcp-notes", "ask");
    expect(rules()).toEqual({
      list_notes: "ask",
      search_notes: "ask",
      add_note: "ask",
      delete_note: "never",
    });
    expect(store.approvals()[ref()]).toBeUndefined();
  });

  it("reads allows the read-only actions and asks for the rest", () => {
    const { service, rules, seen } = fixture();
    service.setRules("mcp-notes", "allow", undefined, seen());
    service.setRules("mcp-notes", "reads", undefined, seen());
    expect(rules()).toEqual({
      list_notes: "allow",
      search_notes: "allow",
      add_note: "ask",
      delete_note: "ask",
    });
  });

  it("writes the approvals once and tells the app once per press", () => {
    const { service, store, ruleChanged, seen } = fixture();
    const approvals = vi.spyOn(store, "writeApprovals");
    const marks = vi.spyOn(store, "writeRuleMarks");
    service.setRules("mcp-notes", "allow", undefined, seen());
    expect(approvals).toHaveBeenCalledTimes(1);
    expect(marks).toHaveBeenCalledTimes(1);
    expect(ruleChanged).toHaveBeenCalledTimes(1);
    service.setRules("mcp-notes", "ask");
    expect(approvals).toHaveBeenCalledTimes(2);
    expect(marks).toHaveBeenCalledTimes(2);
    expect(ruleChanged).toHaveBeenCalledTimes(2);
  });

  it("renews the rule mark only of an action whose rule changes", () => {
    const { service, store, ref, seen } = fixture();
    service.setRules("mcp-notes", "reads", undefined, seen());
    const before = { ...store.ruleMarks()[ref()] };
    service.setRules("mcp-notes", "allow", undefined, seen());
    const after = store.ruleMarks()[ref()]!;
    expect(after.list_notes).toBe(before.list_notes);
    expect(after.search_notes).toBe(before.search_notes);
    expect(after.add_note).not.toBe(before.add_note);
    expect(after.delete_note).not.toBe(before.delete_note);
  });

  it("changes nothing and writes nothing when every on action already has the rule", () => {
    const { service, store, ruleChanged, seen } = fixture();
    service.setRules("mcp-notes", "reads", undefined, seen());
    const approvals = vi.spyOn(store, "writeApprovals");
    ruleChanged.mockClear();
    service.setRules("mcp-notes", "reads", undefined, seen());
    expect(approvals).not.toHaveBeenCalled();
    expect(ruleChanged).not.toHaveBeenCalled();
  });

  it("refuses an Always allow on a stale command revision and saves nothing", () => {
    const { service, store, rules, revision, seen } = fixture({ editable: true });
    expect(() => service.setRules("mcp-notes", "allow", undefined, seen())).toThrow(
      /Refresh|reload|update/i,
    );
    expect(() => service.setRules("mcp-notes", "allow", "0".repeat(64), seen())).toThrow();
    expect(store.approvals()).toEqual({});
    expect(rules().add_note).toBe("ask");
    service.setRules("mcp-notes", "allow", revision(), seen());
    expect(rules().add_note).toBe("allow");
  });

  it("lets Asks you go through on an editable server without a revision", () => {
    const { service, rules, revision, seen } = fixture({ editable: true });
    service.setRules("mcp-notes", "allow", revision(), seen());
    service.setRules("mcp-notes", "ask");
    expect(rules().list_notes).toBe("ask");
  });

  it("refuses a connection that is not an MCP server", () => {
    const { service, store } = fixture();
    expect(() => service.setRules("github", "allow")).toThrow(
      "GitHub is not an MCP server, so its actions are set one by one.",
    );
    expect(store.approvals()).toEqual({});
  });

  it("refuses an Always allow of a roster the person did not see and saves nothing", () => {
    const { service, store, rules, seen, listed, ruleChanged } = fixture();
    const drawn = seen();
    // The server lists one more tool after the view was drawn.
    listed.push(spec("wipe_notes", "changes"));
    expect(() => service.setRules("mcp-notes", "allow", undefined, drawn)).toThrow(
      "The actions changed since you looked. Look at the list again, then choose again.",
    );
    expect(() => service.setRules("mcp-notes", "reads", undefined, drawn)).toThrow(/changed/);
    expect(() => service.setRules("mcp-notes", "allow")).toThrow(/changed/);
    expect(store.approvals()).toEqual({});
    expect(store.ruleMarks()).toEqual({});
    expect(ruleChanged).not.toHaveBeenCalled();
    expect(rules().wipe_notes).toBe("ask");
    // Asks you needs no sight of the roster, and the redrawn view allows.
    service.setRules("mcp-notes", "ask");
    service.setRules("mcp-notes", "allow", undefined, seen());
    expect(rules().wipe_notes).toBe("allow");
  });

  it("refuses an Always allow once the connection was replaced under the same id", () => {
    const { service, store, ref, seen, ruleChanged } = fixture();
    const drawn = seen();
    const refs = store.connections();
    refs["mcp-notes"] = { ...refs["mcp-notes"]!, ref: "replaced-connection" };
    store.writeConnections(refs);
    expect(ref()).toBe("replaced-connection");
    expect(seen()).not.toBe(drawn);
    expect(() => service.setRules("mcp-notes", "allow", undefined, drawn)).toThrow(/changed/);
    expect(store.approvals()).toEqual({});
    expect(ruleChanged).not.toHaveBeenCalled();
    service.setRules("mcp-notes", "allow", undefined, seen());
    expect(Object.keys(store.approvals()["replaced-connection"] ?? {})).toHaveLength(4);
  });

  it("refuses an Always allow drawn before a fresh sign-in and saves no grant", () => {
    const { service, store, seen, signedIn, ruleChanged } = fixture();
    const drawn = seen();
    signedIn.revision = "2000";
    expect(seen()).not.toBe(drawn);
    expect(() => service.setRules("mcp-notes", "allow", undefined, drawn)).toThrow(/changed/);
    expect(store.approvals()).toEqual({});
    expect(ruleChanged).not.toHaveBeenCalled();
    service.setRules("mcp-notes", "allow", undefined, seen());
    expect(Object.keys(store.approvals())).toHaveLength(1);
  });

  it("names the server in the trail from a roster of thousands without a scan per action", () => {
    const { service, seen } = fixture({ extra: 2000 });
    const line = ACTIONS["integration-action-rules"];
    const before = service.view();
    service.setRules("mcp-notes", "allow", undefined, seen());
    const after = service.view();
    expect(line.trailOf?.(["mcp-notes", "allow"], after, before)).toEqual({
      id: "Notes",
      rule: "allow",
    });
    // Count each look at an earlier action's name where no rule moved, so every action is checked:
    // a scan per action would make millions of looks.
    let looks = 0;
    const counted = {
      ...after,
      integrations: after.integrations.map((row) => ({
        ...row,
        actions: row.actions.map((action) =>
          Object.defineProperty({ ...action }, "name", {
            get: () => {
              looks += 1;
              return action.name;
            },
          }),
        ),
      })),
    };
    expect(line.trailOf?.(["mcp-notes", "allow"], after, counted)).toBeNull();
    expect(looks).toBeLessThan(10_000);
  });

  it("draws the roster digest only on an MCP row, from its on actions alone", () => {
    const { service, seen } = fixture();
    const view = service.view().integrations;
    expect(view.find((row) => row.id === "github")?.actionsRevision).toBeUndefined();
    const all = seen();
    expect(all).toMatch(/^[0-9a-f]{64}$/);
    service.configure("mcp-notes", { actions: { delete_note: false } });
    expect(seen()).not.toBe(all);
    service.configure("mcp-notes", { actions: { delete_note: true } });
    expect(seen()).toBe(all);
  });

  it("reads the approvals a constant number of times however many actions the server lists", () => {
    // Each pass of the service reads them once (the press, then the rows and views it rebuilds), never once per action.
    const MOST_READS = 8;
    const readsFor = (extra: number) => {
      const { service, store, seen } = fixture({ extra });
      const drawn = seen();
      const reads = vi.spyOn(store, "approvals");
      service.setRules("mcp-notes", "allow", undefined, drawn);
      const press = reads.mock.calls.length;
      reads.mockClear();
      service.view();
      return { press, view: reads.mock.calls.length };
    };
    const small = readsFor(0);
    const large = readsFor(56);
    expect(large.press).toBeLessThanOrEqual(MOST_READS);
    expect(large).toEqual(small);
  });

  it("is a captain-only line: the first mate's app_change is refused and saves nothing", async () => {
    const { store, rules } = fixture();
    const dispatch = vi.fn(async () => {
      throw new Error("A refused change reaches no request");
    });
    const change = createAppTools({
      dispatch: dispatch as never,
      actor: () => ({ kind: "firstmate", wake: "captain" }),
    }).find((tool) => tool.name === "app_change");
    if (!change) throw new Error("Missing app_change");
    const answer = await change.run({
      action: "integration-action-rules",
      value: { id: "mcp-notes", rule: "allow" },
      evidence: "The captain said to allow every Notes action.",
    });
    expect(answer.text).toBe(
      `This action stays with the captain in Settings. ${ACTIONS["integration-action-rules"].line}`,
    );
    expect(ACTIONS["integration-action-rules"].tier).toBe("yours");
    expect(dispatch).not.toHaveBeenCalled();
    expect(store.approvals()).toEqual({});
    expect(rules().add_note).toBe("ask");
  });
});
