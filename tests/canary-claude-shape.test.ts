import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { type MainDeps, main, REAL_LOGIN_FLAG } from "../scripts/canary-claude-shape.ts";
import { type CanaryReport, describeCanary } from "../scripts/claude-shape-canary.ts";

/**
 * The launch-shape canary uses the person's REAL Claude login and bills a real
 * request (docs/claude-client.md, "The launch-shape canary"), so these tests
 * hold what keeps it opt-in: it does nothing without its flag, and nothing in
 * the repository starts it. The request itself is never made here.
 */
const REPO = join(import.meta.dirname, "..");

function deps(report: CanaryReport): {
  deps: MainDeps;
  printed: string[];
  asked: (string | undefined)[];
} {
  const printed: string[] = [];
  const asked: (string | undefined)[] = [];
  return {
    printed,
    asked,
    deps: {
      print: (line) => printed.push(line),
      load: async () => ({
        module: {
          runCanary: async (options = {}) => {
            asked.push((options as { model?: string }).model);
            return report;
          },
          describeCanary,
        },
      }),
    },
  };
}

const CLEAN: CanaryReport = {
  client: "/bin/claude (known home)",
  shape: { entrypoint: "infinitary" },
  model: "m",
  outcome: "clean",
  said: "ok",
  sessionId: "s-1",
};

const REFUSED: CanaryReport = {
  client: "/bin/claude (known home)",
  shape: { entrypoint: "infinitary" },
  model: "m",
  outcome: "failed",
  failure: {
    error: "OAuth authentication is currently not allowed for this organization.",
    class: "refused",
    evidence: {
      error: "oauth_org_not_allowed",
      status: 403,
      requestId: "req_011ABC",
      clientVersion: "2.1.234",
    },
  },
  sessionId: "s-2",
};

describe("canary-claude-shape", () => {
  it("does nothing without the flag that says it uses the real login", async () => {
    const run = deps(CLEAN);
    const load = vi.fn(run.deps.load);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await main([], { ...run.deps, load })).toBe(2);
    expect(await main(["--model", "x"], { ...run.deps, load })).toBe(2);
    expect(error.mock.calls.flat().join("\n")).toContain(REAL_LOGIN_FLAG);
    error.mockRestore();
    expect(load).not.toHaveBeenCalled();
  });

  it("marks the real login in its first line and exits 0 on a clean turn", async () => {
    const run = deps(CLEAN);
    expect(await main([REAL_LOGIN_FLAG, "--model", "claude-sonnet-5-5"], run.deps)).toBe(0);
    expect(run.printed[0]).toContain("REAL Claude login");
    expect(run.asked).toEqual(["claude-sonnet-5-5"]);
    expect(run.printed.join("\n")).toContain("the turn ended without a failure");
  });

  it("prints the status, the typed error and the request id of a refusal, and exits 1", async () => {
    const run = deps(REFUSED);
    expect(await main([REAL_LOGIN_FLAG], run.deps)).toBe(1);
    const said = run.printed.join("\n");
    expect(said).toContain("HTTP 403");
    expect(said).toContain("oauth_org_not_allowed");
    expect(said).toContain("req_011ABC");
    expect(said).toContain("classed refused");
  });

  it("is started by nothing in the repository: no package script, workflow, check or test", () => {
    const named = /canary-claude-shape|claude-shape-canary/;
    const scripts = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")).scripts as Record<
      string,
      string
    >;
    expect(Object.values(scripts).filter((command) => named.test(command))).toEqual([]);
    const workflows = join(REPO, ".github", "workflows");
    const started = readdirSync(workflows).filter((file) =>
      named.test(readFileSync(join(workflows, file), "utf8")),
    );
    expect(started).toEqual([]);
    // The only importer of the module is the command that gates it.
    const importers = readdirSync(join(REPO, "scripts"))
      .filter((file) => file.endsWith(".ts"))
      .filter((file) =>
        /from "\.\/claude-shape-canary\.ts"/.test(
          readFileSync(join(REPO, "scripts", file), "utf8"),
        ),
      );
    expect(importers).toEqual(["canary-claude-shape.ts"]);
  });
});
