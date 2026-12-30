import { join } from "node:path";
import { Type } from "typebox";
import { describe, expect, it, vi } from "vitest";
import { liveSwitch } from "../../../tests/helpers/closedRun";
import { codingSpec } from "../../../tests/helpers/codingSession";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv } from "../hostEnv";
import type { ModelSession, SessionEvent } from "../session/session";
import { boundTool } from "../session/tools";
import { createDshSessionFactory } from "./session";

/**
 * A crewmate's session on a real DeepSeek Harness runtime (`dsh --profile
 * sdk`), through the production factory: the app's prompt and tools, the
 * runtime's own model route and sign-in (`$DSH_HOME/.credentials.yaml`).
 *
 * OPT-IN ONLY (`INFINITARY_DSH_LIVE=1`), never in CI: it spends a real model
 * turn. `DSH_HOME` must be a writable copy of the DSH home whose profile
 * serves a provider (the `web` profile's `cordis.patch.yml`, via
 * `DSH_PATCH`); the hermetic twin is `dshSession.test.ts`.
 */

const LIVE = liveSwitch("INFINITARY_DSH_LIVE");
const ROUTE = {
  provider: "dsh",
  id: process.env.INFINITARY_DSH_MODEL ?? "fireworks/accounts/fireworks/models/deepseek-v4p1-flash",
};
vi.setConfig({ testTimeout: 5 * 60 * 1000 });

describe.runIf(LIVE)("a DeepSeek Harness session on a real runtime", () => {
  it("runs a prompt to a completed turn", async () => {
    const cwd = scratchDir("dsh-live-");
    const spill = scratchDir("dsh-live-tmp-");
    const factory = createDshSessionFactory({
      log: (line) => console.error(`[dsh-live] ${line}`),
      // DSH spills to os.tmpdir(); keep its files inside this test's scratch folder.
      env: () => hostEnv({ TMPDIR: spill, TMP: spill, TEMP: spill }),
    });
    const spec = codingSpec({
      binding: { backend: "dsh" },
      cwd,
      instructions: "You are a crewmate. Use the note_progress tool when asked.",
      tools: [
        boundTool({
          name: "note_progress",
          label: "Note progress",
          description: "Put one line on the task's timeline.",
          parameters: Type.Object({ text: Type.String() }),
          run: ({ text }) => ({ text: `Noted: ${text}` }),
        }),
      ],
      recordDir: join(cwd, "record"),
      model: ROUTE,
    });
    const session: ModelSession = await factory.open({ ...spec, builtins: "none" });
    const events: SessionEvent[] = [];
    session.subscribe((event) => events.push(event));
    try {
      await session.prompt(
        "Call the note_progress tool with the text 'live' once, then reply with the single word OK.",
      );
      const deltas = events
        .filter(
          (event): event is Extract<SessionEvent, { type: "assistant_delta" }> =>
            event.type === "assistant_delta",
        )
        .map((event) => event.text)
        .join("");
      expect(deltas).toMatch(/OK/i);
      expect(
        events.some((event) => event.type === "tool_start" && event.toolName === "note_progress"),
      ).toBe(true);
      expect(
        events.some((event) => event.type === "tool_end" && event.toolName === "note_progress"),
      ).toBe(true);
      expect(events.some((event) => event.type === "turn_end")).toBe(true);
      expect(events.some((event) => event.type === "turn_failed")).toBe(false);
    } finally {
      session.dispose();
      await session.closed();
    }
  });
});
