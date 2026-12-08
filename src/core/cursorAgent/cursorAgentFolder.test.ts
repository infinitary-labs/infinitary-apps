import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cursorAgentConfig, cursorAgentEnv, loadedFromOutside } from "./cursorAgentFolder";

/**
 * Intent: outside request #379's approved plan - "the program runs in an
 * app-owned folder away from the person's own rules and MCP servers, or the
 * session refuses". The reports are real `grok inspect --json` answers from
 * the installed 2.0.15 (`tests/fixtures/grok/`), their folders renamed:
 * one run in an account's own folder, which loads nothing of the person's,
 * and one run in the person's own home, which loads an instruction file from
 * Claude's folder, a skill from the person's own skills and an MCP server
 * from Claude's settings.
 */

const FIXTURES = join(import.meta.dirname, "../../../tests/fixtures/grok");
const CWD = "/Users/person/project";

function report(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf8"));
}

describe("what Grok Build would load", () => {
  it("finds nothing from outside the working copy in an account's own folder", () => {
    expect(loadedFromOutside(report("inspect-isolated"), CWD)).toEqual([]);
  });

  it("names each instruction file, skill and MCP server the person's own folders would give it", () => {
    expect(loadedFromOutside(report("inspect-outside"), CWD)).toEqual([
      "/Users/person/.claude/Claude.md",
      "/Users/person/.agents/skills/demo/SKILL.md",
      "/Users/person/.claude.json",
    ]);
  });

  it("allows the working copy's own instructions and skills, and none of anyone's hooks, plugins or servers", () => {
    const own = {
      ...report("inspect-isolated"),
      projectInstructions: [{ path: `${CWD}/AGENTS.md`, scope: "project" }],
      skills: [{ name: "release", source: { type: "project", path: `${CWD}/.grok/skills/r.md` } }],
      hooks: [{ name: "format", source: { type: "project", path: `${CWD}/.grok/hooks.json` } }],
      plugins: [{ name: "lint" }],
    };
    expect(loadedFromOutside(own, CWD)).toEqual([`${CWD}/.grok/hooks.json`, "“lint”"]);
  });

  it("reads a report without one of its lists as no answer, never as loading nothing", () => {
    const { mcpServers: _dropped, ...partial } = report("inspect-isolated");
    expect(loadedFromOutside(partial, CWD)).toBeUndefined();
    expect(loadedFromOutside("Loaded cached credentials.", CWD)).toBeUndefined();
  });
});

describe("the account folder's config and environment", () => {
  it("turns off the program's updates and memory and what it would gather from Claude's, Cursor's and Codex's folders, and gives commands the person's home", () => {
    const config = cursorAgentConfig({ HOME: "/Users/ada" }, "darwin");
    expect(config).toContain("[cli]\nauto_update = false");
    expect(config).toContain("[auth]\nforce_cursor_sign_in = true");
    expect(config).toContain("[memory]\nenabled = false");
    for (const program of ["claude", "cursor"]) {
      expect(config).toContain(
        `[compat.${program}]\nagents = false\nhooks = false\nmcps = false\nrules = false\nskills = false`,
      );
    }
    expect(config).toContain("[compat.codex]\nhooks = false\nskills = false");
    expect(config).toContain('[env]\nHOME = "/Users/ada"');
    expect(cursorAgentConfig({ USERPROFILE: "C:\\Users\\Ada" }, "win32")).toContain(
      '[env]\nUSERPROFILE = "C:\\\\Users\\\\Ada"',
    );
  });

  it("runs the program in the account's home and leaves out every variable that could point it at the person's own sign-in or key", () => {
    const env = cursorAgentEnv(
      {
        HOME: "/Users/ada",
        PATH: "/usr/bin",
        GROK_HOME: "/Users/ada/.grok",
        XAI_API_KEY: "xai-key",
        CURSOR_API_KEY: "cursor-key",
        grok_config: "/Users/ada/other.toml",
      },
      "/vault/acct/home",
      "darwin",
    );
    expect(env).toEqual({
      HOME: "/vault/acct/home",
      PATH: "/usr/bin",
      GROK_HOME: "/vault/acct/home/.grok",
      GROK_DISABLE_AUTOUPDATER: "1",
    });
    expect(
      cursorAgentEnv({ USERPROFILE: "C:\\Users\\Ada" }, "C:\\vault\\acct\\home", "win32")
        .USERPROFILE,
    ).toBe("C:\\vault\\acct\\home");
  });
});
