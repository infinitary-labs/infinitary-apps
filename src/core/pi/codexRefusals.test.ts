import { join } from "node:path";
import { CODEX_PROVIDER_ID } from "@shared/providers";
import { afterEach, describe, expect, it } from "vitest";
import {
  type CodexAnswer,
  type CodexStandIn,
  codexStandInRuntime,
  startCodexStandIn,
} from "../../../tests/helpers/codexDialect";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { questionSessionSpec } from "../session/questionSession";
import type { SessionEvent } from "../session/session";
import { catalogRefreshesSettled } from "./modelRuntime";
import { createPiSessionFactory } from "./session";

/**
 * A ChatGPT plan's refusals as a session meets them, through Pi's own Codex
 * client: the client keeps only a message of each, so what the app may read
 * as a spent allowance is decided by what that client writes, never by a
 * sentence copied into a test.
 */

const MODEL = "gpt-6.1-sol";

let service: CodexStandIn | undefined;

afterEach(async () => {
  await service?.close();
  service = undefined;
  await catalogRefreshesSettled();
});

/** One question to a Codex model while the service gives every request this answer. */
async function refusedTurn(answer: CodexAnswer) {
  service = await startCodexStandIn(() => answer);
  const dir = scratchDir("infinitary-codex-refusals-");
  const runtime = await codexStandInRuntime(
    service.url,
    join(dir, "store"),
    CODEX_PROVIDER_ID,
    MODEL,
  );
  const events: SessionEvent[] = [];
  const session = await createPiSessionFactory({ agentDir: join(dir, "agent") }).open(
    questionSessionSpec({
      homeDir: dir,
      binding: { backend: "pi", runtime },
      model: { provider: CODEX_PROVIDER_ID, id: MODEL },
      instruction: "Answer with one word.",
    }),
  );
  session.subscribe((event) => events.push(event));
  try {
    await session.prompt("What kind?").catch(() => {});
  } finally {
    session.dispose();
  }
  const failed = events.filter((event) => event.type === "turn_failed");
  return failed.map(({ error, cutOff }) => ({ error, cutOff }));
}

describe("a Codex refusal, through Pi's own client", () => {
  it("is a spent allowance when the stream says the plan's usage limit is reached", async () => {
    const failed = await refusedTurn({
      streamError: { type: "usage_limit_reached", message: "The usage limit has been reached" },
    });
    expect(failed).toEqual([
      {
        error: "Codex error: The usage limit has been reached",
        cutOff: { class: "no_headroom" },
      },
    ]);
  });

  it("stays an ordinary failure when the stream says something else went wrong", async () => {
    const failed = await refusedTurn({
      streamError: { type: "server_is_overloaded", message: "The server is overloaded" },
    });
    expect(failed).toEqual([{ error: "Codex error: The server is overloaded", cutOff: undefined }]);
  });

  // The client words every HTTP 429 as a usage limit, a rate limit included.
  it("stays an ordinary failure when it is a plain rate limit", async () => {
    const failed = await refusedTurn({
      refused: { status: 429, message: "Rate limit reached for requests" },
    });
    expect(failed).toEqual([{ error: expect.stringContaining("usage limit"), cutOff: undefined }]);
  });
});
