import { createServer } from "node:http";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { CustomDecisionConnections } from "./customDecisionConnections";
import { DECISION_CHECK_QUESTIONS, DECISION_CHECK_STATE } from "./decisionCheck";

// A file entry is available only if both its source and definition still match its approval.
it("holds an approved file connection across every source and definition match", async () => {
  let sent = 0;
  const server = createServer((_request, response) => {
    sent++;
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
    const owner = await CustomDecisionConnections.open(scratchDir("decision-connection-"));
    const path = join("InfWorkflow", "models.json");
    const definition = {
      name: "Support decisions",
      baseUrl: `http://127.0.0.1:${address.port}/typesafe/v1`,
      api: "typesafe-system-one" as const,
      headers: { "x-project-id": "1" },
      models: [{ id: "decision-latest", name: "Support triage", cost: { input: 2, output: 5 } }],
    };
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
    const decision = owner.model(provider, "decision-latest");
    if (!decision) throw new Error("No custom decision model");
    for (const samePath of [true, false]) {
      for (const sameDefinition of [true, false]) {
        owner.applyFile(samePath ? path : join("Other", "models.json"), [
          sameDefinition
            ? entry
            : {
                ...entry,
                definition: { ...definition, headers: { "x-project-id": "review-triage" } },
              },
        ]);
        const result = await decision.decide(
          { purpose: "decision-check" },
          DECISION_CHECK_STATE,
          DECISION_CHECK_QUESTIONS,
          new AbortController().signal,
        );
        if (samePath && sameDefinition) {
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
    expect(sent).toBe(1);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
