import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { expect, it } from "vitest";
import { integrationKeys } from "../../../tests/helpers/integrationKeys";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { openInMemoryDatabase } from "../storage/db";
import { usageReads } from "../storage/homeUsage";
import { UsageStore } from "../storage/usageStore";
import { claudeCodeBodies, standardBodies } from "../usageReport/usageReportFormats";
import { CustomDecisionConnections } from "./customDecisionConnections";
import { DECISION_CHECK_QUESTIONS, DECISION_CHECK_STATE } from "./decisionCheck";

// Accepted maintainer review: file-backed decisions send only while both the source and the exact definition match the approval, without saving a second copy of header values.
it.each(["baseUrl", "endpointUrl"] as const)("scopes %s file approval", async (addressField) => {
  const sent: (string | undefined)[] = [];
  const server = createServer((request, response) => {
    sent.push(request.url);
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        model: "decision-1.14",
        answers: {
          check: {
            type: "choice",
            choice: "color",
            confidence: 0.6,
            probabilities: { color: 0.6 },
          },
        },
        usage: { input_tokens: 250, output_tokens: 20 },
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No loopback listener");
    const directory = scratchDir("decision-connection-");
    const owner = await CustomDecisionConnections.open(directory);
    const path = join("InfWorkflow", "models.json");
    const at = (path: string) =>
      addressField === "baseUrl"
        ? { baseUrl: `http://127.0.0.1:${address.port}${path}` }
        : { endpointUrl: `http://127.0.0.1:${address.port}${path}` };
    const approvedPath = addressField === "baseUrl" ? "/typesafe/v1" : "/classify/";
    const details = {
      name: "Support decisions",
      api: "typesafe-system-one" as const,
      headers: { "x-project-id": "support-intake" },
      models: [{ id: "decision-latest", name: "Support triage", cost: { input: 2, output: 5 } }],
    };
    const definition = { ...details, ...at(approvedPath) };
    const entry = { name: "support", definition };
    owner.applyFile(path, [entry]);
    const revision = owner.view()[0]?.revision;
    if (!revision) throw new Error("Entry not offered for approval");
    expect(owner.offerings()).toEqual([]);
    await expect(
      owner.act({ kind: "add", definition, unencryptedApproved: false }),
    ).rejects.toMatchObject({ category: "destination" });
    await expect(
      owner.act({ kind: "approve", revision, unencryptedApproved: false }),
    ).rejects.toMatchObject({ category: "destination" });
    expect(owner.offerings()).toEqual([]);
    await owner.act({ kind: "approve", revision, unencryptedApproved: true });
    const provider = owner.offerings()[0]?.provider;
    if (!provider) throw new Error("Approved provider missing");
    expect(await readFile(join(directory, "custom.json"), "utf8")).not.toContain("support-intake");
    const reopened = await CustomDecisionConnections.open(directory);
    const decision = reopened.model(provider, "decision-latest");
    if (!decision) throw new Error("No custom decision model");
    for (const samePath of [true, false]) {
      for (const change of ["none", "header", "path"] as const) {
        const current = {
          ...details,
          ...at(change === "path" ? "/different" : approvedPath),
          ...(change === "header" && { headers: { "x-project-id": "review-triage" } }),
        };
        reopened.applyFile(samePath ? path : join("Other", "models.json"), [
          { ...entry, definition: current },
        ]);
        const result = await decision.decide(
          { purpose: "decision-check" },
          DECISION_CHECK_STATE,
          DECISION_CHECK_QUESTIONS,
          new AbortController().signal,
        );
        if (samePath && change === "none") {
          expect(result.answers.check).toMatchObject({
            outcome: "answered",
            value: "color",
            source: `${provider}/decision-latest`,
          });
        } else {
          expect(result.answers.check).toMatchObject({
            outcome: "failed",
            value: "unclear",
            reason: "no-model",
          });
        }
      }
    }
    expect(sent).toEqual([addressField === "baseUrl" ? "/typesafe/v1/systemone" : "/classify/"]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

// Accepted maintainer review: form headers use Secrets; usage shows the connection name without exporting the internal ID.
it("keeps form headers out of settings, reports the connection name, and forgets headers on disconnect", async () => {
  const received: (string | undefined)[] = [];
  const server = createServer((request, response) => {
    received.push(request.headers.authorization);
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        answers: {
          check: {
            type: "choice",
            choice: "color",
            confidence: 0.8,
            probabilities: { color: 0.8 },
          },
        },
        usage: { input_tokens: 250, output_tokens: 20 },
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No loopback listener");
    const secrets = integrationKeys({ answer: undefined });
    const directory = scratchDir("decision-form-");
    const owner = await CustomDecisionConnections.open(directory, secrets.keys);
    const header = "Bearer support-triage-test-token";
    const action = {
      kind: "add" as const,
      definition: {
        ...supportDefinition,
        baseUrl: `http://127.0.0.1:${address.port}/typesafe/v1`,
        headers: { authorization: header },
      },
      unencryptedApproved: true,
    };
    secrets.custody.state = "locked";
    await expect(owner.act(action)).rejects.toThrow();
    await expect(stat(join(directory, "custom.json"))).rejects.toMatchObject({ code: "ENOENT" });

    secrets.custody.state = "open";
    await owner.act(action);
    const entries = await secrets.entries();
    expect(entries).toMatchObject([{ consumer: "decision-models", discoverable: false }]);
    const ref = entries[0]?.ref;
    if (!ref) throw new Error("No stored header reference");
    const saved = await readFile(join(directory, "custom.json"), "utf8");
    expect(JSON.parse(saved)).toMatchObject([{ headerRefs: [{ name: "authorization", ref }] }]);
    expect(saved).not.toContain(header);
    expect(received).toEqual([]);

    const reopened = await CustomDecisionConnections.open(directory, secrets.restart());
    const provider = reopened.offerings()[0]?.provider;
    const decision = provider && reopened.model(provider, "decision-latest");
    if (!decision || !provider) throw new Error("No saved custom decision model");
    const run = await decision.decide(
      { purpose: "decision-check" },
      DECISION_CHECK_STATE,
      DECISION_CHECK_QUESTIONS,
      new AbortController().signal,
    );
    expect(received).toEqual([header]);
    expect(run.answers.check).toMatchObject({ outcome: "answered", value: "color" });
    const call = run.usage[0];
    if (!call) throw new Error("No recorded decision usage");
    const db = openInMemoryDatabase();
    try {
      const store = new UsageStore(db);
      const now = Date.now();
      const rows = store.record({ ...call, taskId: "decision-check", at: now });
      const reads = usageReads(
        store,
        { view: () => ({ models: [], byName: [] }) },
        undefined,
        (id) => reopened.nameOf(id),
      );
      const usage = () => reads.summary({ scope: "all", period: "all" });
      expect((await usage()).models).toMatchObject([{ providerName: "Support decisions" }]);
      const reported = rows.map((row) => ({
        ...row,
        providerName: call.usage.providerName,
        role: "other" as const,
        workKind: null,
        sessionId: "decision-check",
        promptId: "support-triage-check",
      }));
      for (const body of [
        claudeCodeBodies(reported, {}, now),
        standardBodies(reported, [], {}, now),
      ]) {
        const sent = JSON.stringify(body);
        expect(sent).toContain('"stringValue":"Support decisions"');
        expect(sent).not.toContain(provider);
      }
      await reopened.act({ kind: "remove", provider });
      expect((await usage()).models).toMatchObject([{ providerName: "Custom API" }]);
      expect(await secrets.entries()).toEqual([]);
      expect(JSON.parse(await readFile(join(directory, "custom.json"), "utf8"))).toEqual([]);
    } finally {
      db.close();
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

const supportDefinition = {
  name: "Support decisions",
  baseUrl: "http://127.0.0.1:8080/typesafe/v1",
  api: "typesafe-system-one" as const,
  models: [{ id: "decision-latest", name: "Support triage", cost: { input: 2, output: 5 } }],
};

// Accepted maintainer review: if the saved data cannot be read in full,
// recovering usable rows must never turn an add, approval or disconnect into an overwrite.
it.each(["damaged JSON", "one unknown row", "read error"] as const)(
  "starts with usable rows but preserves the original data on %s",
  async (failure) => {
    const directory = scratchDir("decision-unreadable-");
    const file = join(directory, "custom.json");
    const action = {
      kind: "add" as const,
      definition: supportDefinition,
      unencryptedApproved: true,
    };
    const prior = await CustomDecisionConnections.open(directory);
    await prior.act(action);
    const provider = prior.offerings()[0]?.provider;
    if (!provider) throw new Error("Could not arrange an approved connection");
    const good = await readFile(file, "utf8");
    const original =
      failure === "damaged JSON"
        ? good.slice(0, -1)
        : failure === "one unknown row"
          ? `${good.slice(0, -1)},{"version":2}]`
          : good;
    const target = failure === "read error" ? join(file, "recovery.json") : file;
    if (failure === "read error") {
      await rm(file);
      await mkdir(file);
    }
    await writeFile(target, original);

    const owner = await CustomDecisionConnections.open(directory);
    expect(owner.offerings().map((row) => row.provider)).toEqual(
      failure === "one unknown row" ? [provider] : [],
    );
    owner.applyFile("models.json", [{ name: "support", definition: supportDefinition }]);
    const revision = owner.view().find((row) => row.state === "pending")?.revision;
    if (!revision) throw new Error("No pending example connection");
    for (const attempt of [
      action,
      { kind: "approve", revision, unencryptedApproved: true },
      { kind: "remove", provider },
    ] as const) {
      await expect(owner.act(attempt)).rejects.toThrow("This connection could not be saved.");
      expect(await readFile(target, "utf8")).toBe(original);
    }
  },
);
