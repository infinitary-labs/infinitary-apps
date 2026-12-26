import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GOOGLE_DATA_KEPT } from "@shared/integrations";
import { GOOGLE_DATA_FENCE } from "@shared/outsideData";
import { SET_ASIDE_WORDS_ORDER } from "@shared/outsideWordsSetAside";
import { outsideDataDeletedNote } from "@shared/savedOutsideData";
import type { PlacedSpec } from "@shared/work";
import { afterEach, expect, it, vi } from "vitest";
import { fenced, put } from "../../../tests/helpers/outsideWordsHome";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { scriptedClaudeWorld } from "../../../tests/helpers/scriptedClaudeContract";
import { placed, sessionHostHooks, TASK } from "../../../tests/helpers/sessionHostWorld";

sessionHostHooks();
afterEach(() => vi.unstubAllEnvs());

/**
 * INF-18567: Google content past its days "also goes from the Claude
 * client's own files on every computer a task ran on before it moved", and
 * never while the conversation is open there. The home's order, over the
 * real connection to a computer's own run and the conversation it holds.
 */
it("replaces words from outside in a conversation a task left there once the move has closed it", async () => {
  const home = scratchDir("infinitary-left-words-home-");
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  const claude = await scriptedClaudeWorld();
  const at = await placed({ claude, inOlderFolder: true });
  const spec: PlacedSpec = { ...at.spec, binding: { backend: "claude" }, model: claude.model };
  claude.answer({ text: "I answered Lena." });
  await at.order("inf:session:open", [{ orderId: "open:1", task: TASK, spec }]);
  await at.order("inf:session:prompt", [{ orderId: "prompt:1", task: TASK, text: "Answer Lena." }]);
  await at.ended(1);
  const { state } = await at.order("inf:session:open", [{ orderId: "open:2", task: TASK, spec }]);
  const session = state?.resume ?? "no conversation";
  const words = fenced("The invoice for the October shoot is attached.", Date.UTC(2026, 8, 20));
  const kept = join(home, ".claude/projects/-made-up", session);
  const file = put(join(kept, "tool-results/1.txt"), words);
  const asked = { type: "user", message: { role: "user", content: "Answer Lena." } };
  put(`${kept}.jsonl`, `${JSON.stringify(asked)}\n`);
  const note = outsideDataDeletedNote(GOOGLE_DATA_KEPT.what);
  const replace = () =>
    at.connection().ask(at.deviceId, SET_ASIDE_WORDS_ORDER, [
      {
        kinds: [{ label: GOOGLE_DATA_FENCE, until: Date.now(), note }],
        legacy: [],
        left: [{ task: TASK, session, ranAt: Date.now() }],
      },
    ]);

  expect(await replace()).toEqual({ tasks: [] });
  expect(readFileSync(file, "utf8")).toBe(words);

  await at.order("inf:session:close", [
    { orderId: `move-close:${TASK}:1`, task: TASK, keeps: "keep" },
  ]);
  expect(await replace()).toEqual({ tasks: [TASK] });
  expect(readFileSync(file, "utf8")).toBe(note);
});
