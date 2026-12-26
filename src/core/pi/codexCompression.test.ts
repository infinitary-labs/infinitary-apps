import { join } from "node:path";
import zlib from "node:zlib";
import { expect, it, vi } from "vitest";
import { codexStandInRuntime, startCodexStandIn } from "../../../tests/helpers/codexDialect";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { catalogRefreshesSettled } from "./modelRuntime";

// Codex request preparation held the desktop main thread through compression.
// Check the blocking operation itself, not a timing budget that depends on the machine.
it("sends a readable zstd Codex request without compressing synchronously", async () => {
  const service = await startCodexStandIn(() => ({ text: "Done.", stop: "complete" }));
  try {
    const store = join(scratchDir("codex-compression-"), "store");
    const provider = "fm-codex-standin";
    const id = "gpt-6.1-sol";
    const runtime = await codexStandInRuntime(service.url, store, provider, id);
    const model = runtime.getModel(provider, id);
    if (!model) throw new Error("The Codex stand-in has no model.");
    const content = "Compare the spacing of the two screenshots.";
    const encodings: (string | null)[] = [];
    using blocking = vi.spyOn(zlib, "zstdCompressSync");
    const reply = await runtime
      .streamSimple(
        model,
        { messages: [{ role: "user", content, timestamp: 0 }] },
        {
          transport: "sse",
          fetch: (url, init) => {
            encodings.push(new Headers(init?.headers).get("content-encoding"));
            return fetch(url, init);
          },
        },
      )
      .result();
    expect(reply.stopReason).toBe("stop");
    expect(encodings).toEqual(["zstd"]);
    expect(service.requests[0]?.raw).toContain(content);
    expect(blocking).not.toHaveBeenCalled();
  } finally {
    await catalogRefreshesSettled();
    await service.close();
  }
});
