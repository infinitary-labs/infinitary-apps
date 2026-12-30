import { createHash } from "node:crypto";
import { Type } from "typebox";
import { describe, expect, it } from "vitest";
import { fakeBinding } from "../../../tests/helpers/fakeSession";
import { appPathsFor } from "../paths";
import type { ModelRuntime } from "../pi/types";
import { boundTool, FIRSTMATE_TOOLS } from "../session/tools";
import { CLAUDE_SEAT_TOOL_PREFIX } from "../storage/sessionReader";
import { FIRSTMATE_MAX_OUTPUT_TOKENS, seatSessionSpec } from "./seat";

/** A custom-API provider id, in the shape `isCustomApiProvider` admits. */
const CUSTOM_PROVIDER = "fm-custom-0123456789abcdef";

/** A Pi binding whose runtime knows one model at the given configured output limit. */
function piBindingWith(maxTokens: number | undefined) {
  return {
    backend: "pi" as const,
    runtime: {
      getModel: (provider: string, id: string) =>
        provider === CUSTOM_PROVIDER && id === "reasoner-1" && maxTokens !== undefined
          ? { maxTokens }
          : undefined,
    } as unknown as ModelRuntime,
  };
}

/**
 * The seat preset is the production surface the architecture doc describes:
 * builtins none, and exactly the tools the caller passed. No read, grep,
 * find, or ls is added here.
 */

const FILESYSTEM_TOOL_NAMES = ["read", "grep", "find", "ls", "bash", "edit", "write"];

describe("seatSessionSpec", () => {
  it("runs with builtins none and does not add filesystem tools", () => {
    const tool = (name: string) =>
      boundTool({
        name,
        label: name,
        description: "Show a card.",
        parameters: Type.Object({}),
        run: () => ({ text: "ok" }),
      });
    const tools = [tool("app_command")];
    const commands = [tool("emit_card")];
    const spec = seatSessionSpec({
      paths: appPathsFor("/tmp/firstmate"),
      binding: fakeBinding(),
      model: { provider: "fm-mock", id: "mock-1" },
      tools,
      commands,
    });
    expect(spec.builtins).toBe("none");
    expect(spec.tools).toBe(tools);
    expect(spec.appCommands).toBe(commands);
    for (const name of FILESYSTEM_TOOL_NAMES) {
      expect(spec.tools.map((tool) => tool.name)).not.toContain(name);
    }
  });

  it("says how its tools are called only to a Claude seat, and stamps the prompt it served (INF-3718)", () => {
    const specFor = (binding: Parameters<typeof seatSessionSpec>[0]["binding"]) =>
      seatSessionSpec({
        paths: appPathsFor("/tmp/firstmate"),
        binding,
        model: { provider: "fm-mock", id: "mock-1" },
        tools: [],
        commands: [],
      });
    const claude = specFor({ backend: "claude", accountId: "claude-1" });
    const pi = specFor(fakeBinding());
    expect(claude.instructions.base).toContain(
      `Call app_command as ${CLAUDE_SEAT_TOOL_PREFIX}app_command`,
    );
    expect(pi.instructions.base).not.toContain(CLAUDE_SEAT_TOOL_PREFIX);
    // A Claude client resumes only on the prompt its record stamped, so the
    // stamp is the prompt this seat was served, never the Pi seat's.
    for (const spec of [claude, pi]) {
      expect(spec.shape.turns === "rolling" ? spec.shape.record.stamp?.promptSha : null).toBe(
        createHash("sha256").update(spec.instructions.base).digest("hex"),
      );
    }
  });

  it("honors a custom-API model's configured output limit instead of the 8,192-token cap (issue #3568)", () => {
    // The report's connection asked for 65,536; reasoning counts inside
    // that budget on a custom-API connection, so the old clamp cut the
    // turn short with stop reason `length` before any answer was recorded.
    const spec = seatSessionSpec({
      paths: appPathsFor("/tmp/firstmate"),
      binding: piBindingWith(65_536),
      model: { provider: CUSTOM_PROVIDER, id: "reasoner-1" },
      tools: [],
      commands: [],
    });
    expect(spec.bounds?.request?.maxOutputTokens).toBe(65_536);
  });

  it("honors a custom-API model's smaller configured output limit too", () => {
    const spec = seatSessionSpec({
      paths: appPathsFor("/tmp/firstmate"),
      binding: piBindingWith(4_096),
      model: { provider: CUSTOM_PROVIDER, id: "reasoner-1" },
      tools: [],
      commands: [],
    });
    expect(spec.bounds?.request?.maxOutputTokens).toBe(4_096);
  });

  it("keeps the 8,192-token cap when a custom-API model's limit is unknown, the runtime has no lookup, or the seat is not on a custom-API provider", () => {
    const unknown = seatSessionSpec({
      paths: appPathsFor("/tmp/firstmate"),
      binding: piBindingWith(undefined),
      model: { provider: CUSTOM_PROVIDER, id: "reasoner-1" },
      tools: [],
      commands: [],
    });
    const noLookup = seatSessionSpec({
      paths: appPathsFor("/tmp/firstmate"),
      binding: fakeBinding(),
      model: { provider: CUSTOM_PROVIDER, id: "reasoner-1" },
      tools: [],
      commands: [],
    });
    const nonCustom = seatSessionSpec({
      paths: appPathsFor("/tmp/firstmate"),
      binding: piBindingWith(65_536),
      model: { provider: "fm-mock", id: "mock-1" },
      tools: [],
      commands: [],
    });
    const claude = seatSessionSpec({
      paths: appPathsFor("/tmp/firstmate"),
      binding: { backend: "claude", accountId: "claude-1" },
      model: { provider: CUSTOM_PROVIDER, id: "reasoner-1" },
      tools: [],
      commands: [],
    });
    for (const spec of [unknown, noLookup, nonCustom, claude])
      expect(spec.bounds?.request?.maxOutputTokens).toBe(FIRSTMATE_MAX_OUTPUT_TOKENS);
  });

  it("offers no filesystem tool in the Firstmate tool set", () => {
    const names = FIRSTMATE_TOOLS.map((tool) => tool.name);
    for (const name of FILESYSTEM_TOOL_NAMES) {
      expect(names, name).not.toContain(name);
    }
  });
});
