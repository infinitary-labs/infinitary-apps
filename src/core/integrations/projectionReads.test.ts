import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { IntegrationActionSpec, IntegrationBinding, IntegrationConnection } from "./binding";
import { IntegrationsService } from "./service";
import { IntegrationSettingsStore } from "./store";
import { actionSignature } from "./yeses";

/**
 * Regression guard for the per-action approval-read main-thread pause fix:
 * synchronous integration projections and call pre-checks must not re-read
 * action-approvals.json, chosen-asks.json, or place-keeps.json once per action,
 * while execution-time authorization and async prepare boundaries must always
 * read fresh state and preserve every permission rule.
 */

function makeAction(
  name: string,
  effect: IntegrationActionSpec["effect"] = "reads",
  extra: Partial<IntegrationActionSpec> = {},
): IntegrationActionSpec {
  return {
    name,
    label: name,
    description: `Description for ${name}`,
    effect,
    input: z.object({}).strict(),
    ...extra,
  };
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashSeed(label: string): number {
  let h = 2166136261;
  for (let i = 0; i < label.length; i++) {
    h ^= label.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

describe("synchronous integration projection reads", () => {
  it("reads approvals, chosen-asks and place-keeps at most once per synchronous projection and never per action", async () => {
    const dir = join(scratchDir("fm-int-proj-reads-"), "integrations");
    const store = new IntegrationSettingsStore(dir);

    const mcpActions = Array.from({ length: 83 }, (_, i) =>
      makeAction(`act_${String(i).padStart(3, "0")}`, i % 3 === 0 ? "reads" : "changes"),
    );
    const googleActions = [
      makeAction("list_mail", "reads"),
      makeAction("read_docs", "reads"),
      makeAction("draft_mail", "changes"),
      makeAction("edit_sheet", "changes"),
      makeAction("send_mail", "sends"),
      makeAction("save_file", "reads", { delivers: "file" }),
    ];

    let prepared = 0;
    let called = 0;
    const mcpBinding: IntegrationBinding = {
      kind: "mcp",
      many: true,
      connections: () => [
        { id: "mcp-big", name: "Big MCP", account: null, health: "ok", actions: mcpActions },
        {
          id: "mcp-two",
          name: "Second MCP",
          account: null,
          health: "ok",
          actions: mcpActions.slice(0, 10),
        },
      ],
      prepare: async () => {
        prepared++;
        await Promise.resolve();
      },
      check: async () => {},
      remove: () => {},
      call: async () => {
        called++;
        return { text: "ok" };
      },
    };
    const googleBinding: IntegrationBinding = {
      kind: "google",
      asksItself: { name: "Google", effects: ["reads", "changes"] },
      connections: () => [
        {
          id: "google",
          name: "Google",
          account: "a@example.com",
          health: "ok",
          actions: googleActions,
        },
      ],
      check: async () => {},
      remove: () => {},
      call: async () => ({ text: "ok" }),
    };

    const service = new IntegrationsService({
      store,
      bindings: [mcpBinding, googleBinding],
      push: () => {},
    });

    service.view();
    const refs = store.connections();
    const grants: Record<string, Record<string, string>> = {};
    for (const [id, actions] of [
      ["mcp-big", mcpActions],
      ["mcp-two", mcpActions.slice(0, 10)],
    ] as const) {
      const ref = refs[id]?.ref;
      if (!ref) throw new Error(`missing ref for ${id}`);
      grants[ref] = Object.fromEntries(actions.map((a) => [a.name, actionSignature(a)]));
    }
    // Leave eligible Google reads/changes ungranted so every projection exercises placeAsks.
    store.writeApprovals(grants);
    const googleRef = refs.google?.ref;
    if (!googleRef) throw new Error("missing google ref");
    store.writeChosenAsks({ [googleRef]: ["draft_mail"] });

    const approvalsSpy = vi.spyOn(store, "approvals");
    const chosenSpy = vi.spyOn(store, "chosenAsks");
    const keepsSpy = vi.spyOn(store, "placeKeeps");
    const resetSpies = () => {
      approvalsSpy.mockClear();
      chosenSpy.mockClear();
      keepsSpy.mockClear();
    };

    const expectGoogleRules = (actions: { name: string; rule: string }[]) => {
      const byName = Object.fromEntries(actions.map((a) => [a.name, a.rule]));
      expect(byName).toEqual({
        list_mail: "allow",
        read_docs: "allow",
        draft_mail: "ask",
        edit_sheet: "allow",
        send_mail: "ask",
        save_file: "allow",
      });
    };

    resetSpies();
    const view = service.changed();
    expect(view.integrations).toHaveLength(3);
    const googleView = view.integrations.find((row) => row.id === "google");
    expectGoogleRules(googleView?.actions ?? []);
    expect(approvalsSpy).toHaveBeenCalledTimes(2);
    expect(chosenSpy).toHaveBeenCalledTimes(2);
    expect(keepsSpy).toHaveBeenCalledTimes(2);

    resetSpies();
    const line = service.rosterLine();
    expect(line).toContain("Big MCP");
    expect(approvalsSpy).toHaveBeenCalledTimes(1);
    expect(chosenSpy).toHaveBeenCalledTimes(1);
    expect(keepsSpy).toHaveBeenCalledTimes(1);

    resetSpies();
    const roster = service.roster();
    expect(roster.length).toBeGreaterThanOrEqual(3);
    const googleRoster = roster.find((row) => row.id === "google") as
      | { actions: { name: string; rule: string }[] }
      | undefined;
    expectGoogleRules(googleRoster?.actions ?? []);
    expect(approvalsSpy).toHaveBeenCalledTimes(2);
    expect(chosenSpy).toHaveBeenCalledTimes(2);
    expect(keepsSpy).toHaveBeenCalledTimes(1);

    resetSpies();
    const shownMcp = service.show("mcp-big");
    expect("actions" in shownMcp && (shownMcp.actions as unknown[]).length).toBe(83);
    expect(approvalsSpy).toHaveBeenCalledTimes(2);
    expect(chosenSpy).toHaveBeenCalledTimes(1);
    expect(keepsSpy).toHaveBeenCalledTimes(1);

    resetSpies();
    const shownGoogle = service.show("google") as { actions: { name: string; rule: string }[] };
    expectGoogleRules(shownGoogle.actions);
    expect(approvalsSpy).toHaveBeenCalledTimes(2);
    expect(chosenSpy).toHaveBeenCalledTimes(2);
    expect(keepsSpy).toHaveBeenCalledTimes(1);

    const panel = service.forPanel({
      key: "workspace:test",
      title: "Test panel",
      uses: [
        { integration: "mcp-two", actions: ["act_000"], why: "test" },
        {
          integration: "google",
          actions: ["list_mail", "read_docs", "draft_mail", "edit_sheet", "send_mail"],
          why: "test",
        },
        { integration: "mcp-big", actions: ["act_000", "act_001"], why: "test" },
      ],
    });

    resetSpies();
    const panelList = panel.list();
    expect(panelList).toHaveLength(3);
    const panelGoogle = panelList.find((row) => row.id === "google") as
      | { actions: { name: string; rule: string }[] }
      | undefined;
    expect(Object.fromEntries((panelGoogle?.actions ?? []).map((a) => [a.name, a.rule]))).toEqual({
      list_mail: "allow",
      read_docs: "allow",
      draft_mail: "ask",
      edit_sheet: "allow",
      send_mail: "ask",
    });
    expect(approvalsSpy).toHaveBeenCalledTimes(2);
    expect(chosenSpy).toHaveBeenCalledTimes(2);

    resetSpies();
    const panelShow = panel.show("google") as { actions: { name: string; rule: string }[] };
    expect(Object.fromEntries(panelShow.actions.map((a) => [a.name, a.rule]))).toEqual({
      list_mail: "allow",
      read_docs: "allow",
      draft_mail: "ask",
      edit_sheet: "allow",
      send_mail: "ask",
    });
    expect(approvalsSpy).toHaveBeenCalledTimes(2);
    expect(chosenSpy).toHaveBeenCalledTimes(2);

    resetSpies();
    const callRes = await panel.call("mcp-big", "act_000", {});
    expect(callRes.refused).toBeUndefined();
    expect(prepared).toBe(1);
    expect(called).toBe(1);
    // Reconcile before prepare + reconcile after prepare + fresh execution-time granted() check.
    expect(approvalsSpy).toHaveBeenCalledTimes(3);

    // Uncovered panel call looks up its manifest reason once per fresh lookup, not per manifest entry.
    resetSpies();
    const askedRes = await panel.call("google", "send_mail", {});
    expect(askedRes.refused).toBeDefined();
    expect(approvalsSpy).toHaveBeenCalledTimes(4);

    const reader = service.forReader("task-reader");
    resetSpies();
    const readerList = await reader.list();
    expect(readerList.length).toBeGreaterThanOrEqual(3);
    expect(approvalsSpy).toHaveBeenCalledTimes(2);

    resetSpies();
    const readerShow = await reader.show("google");
    expect("actions" in readerShow && (readerShow.actions as unknown[]).length).toBe(6);
    expect(approvalsSpy).toHaveBeenCalledTimes(2);
  });

  // Formal verification — Rule 1 (Property test, fixed seed).
  // Rule: For any combination of connections, actions, saved approvals,
  // chosen-asks, place-keeps, and off-action settings, every synchronous
  // read-only projection (view, roster, rosterLine, show, forPanel, forReader)
  // produces the exact same action rules, kept-choice metadata, and roster facts
  // as the fixture's intended state.
  it("property: synchronous projections match independent fixture expectations across generated states", async () => {
    const SEED = "projection-equivalence-v1";
    const CASES = 50;
    const rand = mulberry32(hashSeed(SEED));
    const pick = <T>(arr: readonly T[]): T => {
      const item = arr[Math.floor(rand() * arr.length)];
      if (item === undefined) throw new Error("empty pick");
      return item;
    };
    const bool = (p = 0.5) => rand() < p;

    for (let c = 0; c < CASES; c++) {
      const dir = join(scratchDir(`fm-int-prop-${c}-`), "integrations");
      const store = new IntegrationSettingsStore(dir);

      const effects: IntegrationActionSpec["effect"][] = ["reads", "changes", "sends"];
      const makeSpecs = (prefix: string, count: number): IntegrationActionSpec[] =>
        Array.from({ length: count }, (_, i) => {
          const effect = pick(effects);
          const delivers = effect === "reads" && bool(0.2) ? ("file" as const) : undefined;
          const earlier = bool(0.2) ? `Old description for ${prefix}_${i}` : undefined;
          return makeAction(`${prefix}_${i}`, effect, {
            ...(delivers ? { delivers } : {}),
            ...(earlier ? { earlier } : {}),
          });
        });

      const mcpCount = Math.floor(rand() * 3);
      const mcpConns: IntegrationConnection[] = Array.from({ length: mcpCount }, (_, j) => ({
        id: `mcp-${j}`,
        name: `Server ${j}`,
        account: bool(0.4) ? `user${j}@example.com` : null,
        health: bool(0.2) ? "needs_reauth" : "ok",
        actions: makeSpecs(`m${j}`, Math.floor(rand() * 8)),
      }));
      const includeGoogle = bool(0.8);
      const googleConn: IntegrationConnection = {
        id: "google",
        name: "Google",
        account: bool(0.7) ? "cap@example.com" : null,
        health: bool(0.2) ? "needs_reauth" : "ok",
        actions: makeSpecs("g", Math.floor(rand() * 8)),
      };

      const bindings: IntegrationBinding[] = [];
      if (mcpConns.length > 0) {
        bindings.push({
          kind: "mcp",
          many: true,
          connections: () => mcpConns,
          check: async () => {},
          remove: () => {},
          call: async () => ({ text: "ok" }),
        });
      }
      if (includeGoogle) {
        bindings.push({
          kind: "google",
          asksItself: { name: "Google", effects: ["reads", "changes"] },
          connections: () => [googleConn],
          check: async () => {},
          remove: () => {},
          call: async () => ({ text: "ok" }),
        });
      }

      const service = new IntegrationsService({ store, bindings, push: () => {} });
      service.view();
      const refs = store.connections();
      const allConns = [
        ...(includeGoogle ? [{ kind: "google" as const, conn: googleConn }] : []),
        ...mcpConns.map((conn) => ({ kind: "mcp" as const, conn })),
      ];

      const settings: Record<string, { paused?: boolean; off?: string[] }> = {};
      const approvals: Record<string, Record<string, string>> = {};
      const chosenAsks: Record<string, string[]> = {};
      const placeKeeps: Record<
        string,
        { action: string; tool: string; choice: string; label: string; asker: string; at: number }[]
      > = {};

      // Record independent fixture expectations before running any service projection.
      const corruptApprovals = bool(0.1);
      const corruptChosen = bool(0.1);
      const expectedRules = new Map<string, "allow" | "ask" | "never">();
      const expectedReaderRules = new Map<string, "allow" | "ask" | "never" | "closed">();
      const expectedPlaceKept = new Map<
        string,
        { asker: string; label: string; at: number } | undefined
      >();
      const expectedRosterParts: string[] = [];
      const panelUses: { integration: string; actions: string[]; why: string }[] = [];

      for (const { kind, conn } of allConns) {
        const ref = refs[conn.id]?.ref;
        if (!ref) continue;
        const offSet = new Set(conn.actions.filter(() => bool(0.25)).map((a) => a.name));
        const paused = bool(0.2);
        if (offSet.size > 0 || paused) {
          settings[conn.id] = {
            ...(paused ? { paused: true } : {}),
            ...(offSet.size > 0 ? { off: [...offSet] } : {}),
          };
        }

        const facts = [
          conn.account ? `signed in as ${conn.account}` : undefined,
          paused ? "paused" : undefined,
          conn.health === "needs_reauth" ? "needs a sign-in again" : undefined,
        ].filter(Boolean);
        const label = conn.name ?? conn.id;
        expectedRosterParts.push(facts.length > 0 ? `${label} (${facts.join(", ")})` : label);

        const declaredForPanel = conn.actions.filter(() => bool(0.6)).map((a) => a.name);
        if (bool(0.75)) {
          panelUses.push({ integration: conn.id, actions: declaredForPanel, why: "check" });
        }

        for (const spec of conn.actions) {
          const r = rand();
          let grantHolds = false;
          if (r < 0.4) {
            const byRef = approvals[ref] ?? {};
            byRef[spec.name] = actionSignature(spec);
            approvals[ref] = byRef;
            grantHolds = !corruptApprovals;
          } else if (r < 0.5 && spec.earlier) {
            const byRef = approvals[ref] ?? {};
            byRef[spec.name] = JSON.stringify([spec.earlier, spec.effect]);
            approvals[ref] = byRef;
            grantHolds = !corruptApprovals;
          } else if (r < 0.6) {
            // Invalid signature must be pruned by reconcileRows and never allow.
            const byRef = approvals[ref] ?? {};
            byRef[spec.name] = JSON.stringify(["tampered", spec.effect]);
            approvals[ref] = byRef;
          }

          const inChosen = kind === "google" && bool(0.3);
          if (inChosen) {
            const list = chosenAsks[ref] ?? [];
            list.push(spec.name);
            chosenAsks[ref] = list;
          }

          let newestKeep: { asker: string; label: string; at: number } | undefined;
          const keepCount = bool(0.25) ? (bool(0.5) ? 2 : 1) : 0;
          for (let k = 0; k < keepCount; k++) {
            const entry = {
              action: spec.name,
              tool: spec.name,
              choice: `always-${k}`,
              label: `Always ${k}`,
              asker: "Google",
              at: 1000 + Math.floor(rand() * 5000),
            };
            const keeps = placeKeeps[ref] ?? [];
            keeps.push(entry);
            placeKeeps[ref] = keeps;
            if (!newestKeep || entry.at >= newestKeep.at) {
              newestKeep = { asker: entry.asker, label: entry.label, at: entry.at };
            }
          }

          const key = `${conn.id}:${spec.name}`;
          const isOff = offSet.has(spec.name);
          const placeAsksNow =
            kind === "google" &&
            (spec.effect === "reads" || spec.effect === "changes") &&
            !corruptChosen &&
            !inChosen;
          expectedRules.set(key, isOff ? "never" : grantHolds || placeAsksNow ? "allow" : "ask");
          expectedReaderRules.set(
            key,
            spec.delivers === "file"
              ? "closed"
              : isOff
                ? "never"
                : spec.effect === "reads" && kind !== "mcp" && grantHolds
                  ? "allow"
                  : "ask",
          );
          expectedPlaceKept.set(key, newestKeep);
        }
      }

      store.write(settings);
      if (corruptApprovals) {
        writeFileSync(join(dir, "action-approvals.json"), "{broken json", "utf8");
      } else {
        store.writeApprovals(approvals);
      }
      if (corruptChosen) {
        writeFileSync(join(dir, "chosen-asks.json"), "{broken json", "utf8");
      } else {
        store.writeChosenAsks(chosenAsks);
      }
      store.writePlaceKeeps(placeKeeps);

      const view = service.view();
      const roster = service.roster();
      const rosterLine = service.rosterLine();
      const panel = service.forPanel({
        key: "workspace:prop",
        title: "Prop panel",
        uses: panelUses,
      });
      const panelList = panel.list();
      const reader = service.forReader("task-r");
      const readerList = await reader.list();

      expect(rosterLine).toBe(
        expectedRosterParts.length > 0 ? expectedRosterParts.join("; ") : undefined,
      );
      expect(panelList.map((row) => row.id)).toEqual(
        allConns
          .filter(({ conn }) => panelUses.some((u) => u.integration === conn.id))
          .map(({ conn }) => conn.id),
      );

      for (const { conn } of allConns) {
        const vRow = view.integrations.find((r) => r.id === conn.id);
        expect(vRow).toBeDefined();
        const rRow = roster.find((r) => r.id === conn.id) as
          | { actions: { name: string; rule: string }[] }
          | undefined;
        expect(rRow).toBeDefined();
        const sRow = service.show(conn.id) as { actions: { name: string; rule: string }[] };
        const rdRow = readerList.find((r) => r.id === conn.id) as
          | { actions: { name: string; rule: string }[] }
          | undefined;
        const rdShow = (await reader.show(conn.id)) as {
          actions: { name: string; rule: string }[];
        };

        const pUse = panelUses.find((u) => u.integration === conn.id);
        const pListRow = panelList.find((r) => r.id === conn.id) as
          | { actions: { name: string; rule: string }[] }
          | undefined;
        const pShow = panel.show(conn.id);
        if (pUse) {
          expect(pListRow?.actions.map((a) => a.name)).toEqual(pUse.actions);
          expect(
            "actions" in pShow && (pShow.actions as { name: string }[]).map((a) => a.name),
          ).toEqual(pUse.actions);
        } else {
          expect(pListRow).toBeUndefined();
          expect("refused" in pShow && pShow.refused).toBe("refused");
        }

        for (const spec of conn.actions) {
          const key = `${conn.id}:${spec.name}`;
          const want = expectedRules.get(key);
          const wantReader = expectedReaderRules.get(key);
          const vAction = vRow?.actions.find((a) => a.name === spec.name);
          expect(vAction?.rule).toBe(want);
          expect(vAction?.placeKept).toEqual(expectedPlaceKept.get(key));
          expect(rRow?.actions.find((a) => a.name === spec.name)?.rule).toBe(want);
          expect(sRow.actions.find((a) => a.name === spec.name)?.rule).toBe(want);
          expect(rdRow?.actions.find((a) => a.name === spec.name)?.rule).toBe(wantReader);
          expect(rdShow.actions.find((a) => a.name === spec.name)?.rule).toBe(wantReader);
          if (pUse?.actions.includes(spec.name)) {
            expect(pListRow?.actions.find((a) => a.name === spec.name)?.rule).toBe(want);
            expect(
              "actions" in pShow
                ? (pShow.actions as { name: string; rule: string }[]).find(
                    (a) => a.name === spec.name,
                  )?.rule
                : undefined,
            ).toBe(want);
          }
        }
      }
    }
  });

  // Formal verification — Rule 2 (Bounded check, exhaustive over all mutation kinds x timing x callers).
  // Rule: Across every asynchronous prepare boundary and every permission-invalidating
  // mutation (revoke via setRule, malformed approvals file, account change, tool
  // signature change, action toggled off, sign-in again), execution-time
  // authorization and subsequent projections never retain a stale grant.
  it("bounded: never retains stale grants across async prepare or permission mutations", async () => {
    const mutations = [
      "revoke-setRule",
      "malformed-approvals-file",
      "account-change",
      "tool-signature-change",
      "action-toggled-off",
      "sign-in-again",
    ] as const;
    const timings = ["during-prepare-await", "between-sequential-calls"] as const;
    const callers = ["panel", "task", "reader"] as const;

    for (const mutation of mutations) {
      for (const timing of timings) {
        for (const callerKind of callers) {
          const dir = join(
            scratchDir(`fm-int-fresh-${mutation}-${timing}-${callerKind}-`),
            "integrations",
          );
          const store = new IntegrationSettingsStore(dir);

          let account: string | null = "alice@example.com";
          let description = "Original tool description";
          let called = 0;
          let onPrepare: (() => Promise<void>) | undefined;

          // Non-MCP binding without asksItself lets reader run granted reads before mutation.
          const isReader = callerKind === "reader";
          const binding: IntegrationBinding = {
            kind: isReader ? "google" : "mcp",
            ...(isReader ? {} : { many: true as const }),
            connections: () => [
              {
                id: isReader ? "google" : "mcp-fresh",
                name: isReader ? "Google" : "Fresh MCP",
                account,
                health: "ok",
                signIn: true,
                actions: [
                  makeAction("read_item", "reads", { description }),
                  makeAction("other_item", "reads"),
                ],
              },
            ],
            prepare: async () => {
              await Promise.resolve();
              const hook = onPrepare;
              onPrepare = undefined;
              await hook?.();
            },
            signInAgain: async () => {},
            check: async () => {},
            remove: () => {},
            call: async () => {
              called++;
              return { text: "ran" };
            },
          };

          const connId = isReader ? "google" : "mcp-fresh";
          const service = new IntegrationsService({
            store,
            bindings: [binding],
            push: () => {},
            readers: {
              is: (taskId) => taskId === "reader-task",
              holds: () => {},
            },
          });

          service.setRule(connId, "read_item", true);
          expect(service.view().integrations[0]?.actions[0]?.rule).toBe("allow");

          const applyMutation = async () => {
            if (mutation === "revoke-setRule") {
              service.setRule(connId, "read_item", false);
            } else if (mutation === "malformed-approvals-file") {
              writeFileSync(join(dir, "action-approvals.json"), "{not-valid-json", "utf8");
            } else if (mutation === "account-change") {
              account = "bob@example.com";
            } else if (mutation === "tool-signature-change") {
              description = "Mutated tool description";
            } else if (mutation === "action-toggled-off") {
              service.configure(connId, { actions: { read_item: false } });
            } else if (mutation === "sign-in-again") {
              await service.signInAgain(connId);
            }
          };

          const invoke = () => {
            if (callerKind === "panel") {
              const panel = service.forPanel({
                key: "workspace:p",
                title: "P",
                uses: [{ integration: connId, actions: ["read_item"], why: "check" }],
              });
              return panel.call(connId, "read_item", {});
            }
            if (callerKind === "reader") {
              return service
                .forReader("reader-task")
                .call(connId, "read_item", {}, undefined, "why");
            }
            return service.forTask("crew-task").call(connId, "read_item", {}, undefined, "why");
          };

          service.view();
          service.roster();
          service.show(connId);

          if (timing === "between-sequential-calls") {
            const first = await invoke();
            expect(first.refused).toBeUndefined();
            expect(called).toBe(1);

            await applyMutation();

            const second = await invoke();
            expect(second.refused).toBeDefined();
            expect(called).toBe(1);
          } else {
            onPrepare = applyMutation;
            const res = await invoke();
            expect(res.refused).toBeDefined();
            expect(called).toBe(0);
          }

          const expectedAfter = mutation === "action-toggled-off" ? "never" : "ask";
          expect(service.view().integrations[0]?.actions[0]?.rule).toBe(expectedAfter);
          const shownAfter = service.show(connId) as { actions: { name: string; rule: string }[] };
          expect(shownAfter.actions[0]?.rule).toBe(expectedAfter);

          // Reverting a changed tool description must not revive a pruned grant.
          if (mutation === "tool-signature-change") {
            description = "Original tool description";
            expect(service.view().integrations[0]?.actions[0]?.rule).toBe("ask");
            const revived = await invoke();
            expect(revived.refused).toBeDefined();
            expect(called).toBe(timing === "between-sequential-calls" ? 1 : 0);
          }
        }
      }
    }
  });
});
