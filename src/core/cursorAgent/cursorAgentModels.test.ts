import { CURSOR_AGENT_PROVIDER_ID } from "@shared/cursorAgent";
import { listedIds } from "@shared/modelListing";
import { describe, expect, it } from "vitest";
import { cursorAgentAvailableModels } from "./cursorAgentModels";

// Intent: the Cursor models asked for by name on the change - the four
// Gemini 4 models the plan offers, GPT-6.1 Terra, GPT-6.3 Astra, GPT-6 Luna
// and Claude Fable 5.2 - get a row on the Models board before an account's
// first session hands over Grok Build's own list for that sign-in
// (docs/cursor-agent-client.md, "The model list").
const ASKED = [
  "gemini-4-neon",
  "gemini-4-carbon",
  "gemini-4-hydrogen",
  "gemini-4-argon",
  "gpt-6.1-terra",
  "gpt-6.3-astra",
  "gpt-6-luna",
  "claude-fable-5-2",
];

describe("a Cursor account's model rows", () => {
  it("lists the four Gemini 4 models, GPT-6.1 Terra, GPT-6.3 Astra, GPT-6 Luna and Claude Fable 5.2 before its first session", () => {
    const served = cursorAgentAvailableModels().map((model) => model.id);
    const listed = listedIds(CURSOR_AGENT_PROVIDER_ID, served);
    for (const id of ASKED) expect(listed, id).toContain(id);
  });
});
