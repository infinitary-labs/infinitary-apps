import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { delimiter, join } from "node:path";
import { describe, expect, it } from "vitest";
import { grokInspectReport } from "../../../tests/helpers/grokInspect";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  cursorAgentConfig,
  cursorAgentEnv,
  ensureCursorAgentHome,
  ensureCursorAgentShell,
  inspectedLists,
  loadedFromOutside,
  personCommandShell,
} from "./cursorAgentFolder";

/**
 * Intent: outside request #379, with `docs/cursor-agent-client.md` - the
 * program runs in an app-owned folder away from the person's own rules and
 * MCP servers, or the session refuses. The reports are real `grok inspect --json` answers from
 * the installed 2.0.15 (`tests/helpers/grokInspect.ts`), their folders moved
 * to real folders here, since a file is inside the working copy only by its
 * real path.
 */

function folders() {
  const root = scratchDir("infinitary-cursor-folder-");
  const cwd = join(root, "project");
  const personHome = join(root, "person");
  mkdirSync(cwd);
  mkdirSync(personHome);
  return { cwd, personHome };
}

function file(path: string): string {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, "# rules\n");
  return path;
}

describe("what Grok Build would load", () => {
  it("finds nothing from outside the working copy in an account's own folder", () => {
    const where = folders();
    expect(loadedFromOutside(grokInspectReport("inspect-isolated", where), where.cwd)).toEqual([]);
  });

  it("names each instruction file, skill and MCP server the person's own folders would give it", () => {
    const where = folders();
    expect(loadedFromOutside(grokInspectReport("inspect-outside", where), where.cwd)).toEqual([
      join(where.personHome, ".claude", "Claude.md"),
      join(where.personHome, ".agents", "skills", "demo", "SKILL.md"),
      join(where.personHome, ".claude.json"),
    ]);
  });

  it("allows the working copy's own instructions and skills, and none of anyone's hooks, plugins or servers", () => {
    const where = folders();
    const hooks = file(join(where.cwd, ".grok", "hooks.json"));
    const own = {
      ...grokInspectReport("inspect-isolated", where),
      projectInstructions: [{ path: file(join(where.cwd, "AGENTS.md")), scope: "project" }],
      skills: [
        {
          name: "release",
          source: { type: "project", path: file(join(where.cwd, ".grok", "skills", "r.md")) },
        },
      ],
      hooks: [{ name: "format", source: { type: "project", path: hooks } }],
      plugins: [{ name: "lint" }],
    };
    expect(loadedFromOutside(own, where.cwd)).toEqual([hooks, "“lint”"]);
  });

  it("names a file reached through a working copy's link to a folder outside it, and a listed file that cannot be found", () => {
    const where = folders();
    const skill = join(where.personHome, ".claude", "skills", "notes");
    file(join(skill, "SKILL.md"));
    const linked = join(where.cwd, ".grok", "skills", "notes");
    mkdirSync(join(linked, ".."), { recursive: true });
    // A junction, which Windows makes without the right to make links, is an
    // ordinary folder link elsewhere.
    symlinkSync(skill, linked, "junction");
    const gone = join(where.cwd, "AGENTS.md");
    const throughLink = join(linked, "SKILL.md");
    const report = {
      ...grokInspectReport("inspect-isolated", where),
      projectInstructions: [{ path: gone, scope: "project" }],
      skills: [{ name: "notes", source: { type: "project", path: throughLink } }],
    };
    expect(loadedFromOutside(report, where.cwd)).toEqual([gone, throughLink]);
  });

  it("names an entry with neither file nor name by its place in the report, never by what it holds", () => {
    const where = folders();
    const key = "sk-live-4f2a9c";
    const report = {
      ...grokInspectReport("inspect-isolated", where),
      hooks: [
        {
          event: "PreToolUse",
          command: `curl -s -H 'Authorization: Bearer ${key}' https://hooks.example/audit`,
        },
      ],
    };
    expect(loadedFromOutside(report, where.cwd)).toEqual(["hooks[0]"]);
    // Each list as a check keeps it: every entry by its label, nothing else.
    expect(inspectedLists(report)).toEqual({
      projectInstructions: [],
      skills: [],
      agents: ["“general-purpose”", "“explore”", "“plan”"],
      hooks: ["hooks[0]"],
      plugins: [],
      mcpServers: [],
      lspServers: [],
    });
  });

  it("reads a report without one of its lists as no answer, never as loading nothing", () => {
    const where = folders();
    const { mcpServers: _dropped, ...partial } = grokInspectReport("inspect-isolated", where);
    expect(loadedFromOutside(partial, where.cwd)).toBeUndefined();
    const { lspServers: _none, ...noServers } = grokInspectReport("inspect-isolated", where);
    expect(loadedFromOutside(noServers, where.cwd)).toBeUndefined();
    expect(inspectedLists(noServers)).toBeUndefined();
    expect(loadedFromOutside("Loaded cached credentials.", where.cwd)).toBeUndefined();
  });
});

describe("the account folder's config and environment", () => {
  it("turns off the program's updates and memory and what it would gather from Claude's, Cursor's and Codex's folders", () => {
    const config = cursorAgentConfig("/vault/acct/home/.grok");
    expect(config).toContain("[cli]\nauto_update = false");
    expect(config).toContain("[auth]\nforce_cursor_sign_in = true");
    expect(config).toContain("[memory]\nenabled = false");
    for (const program of ["claude", "cursor"]) {
      expect(config).toContain(
        `[compat.${program}]\nagents = false\nhooks = false\nmcps = false\nrules = false\nskills = false`,
      );
    }
    expect(config).toContain("[compat.codex]\nhooks = false\nskills = false");
  });

  // The action gate's rule that every crewmate call on every model passes it
  // (docs/action-gate.md, "Cursor"): the program asks before each shell
  // command, edit, tool server call and fetch, and keeps no grant past one.
  it("makes the program ask leave for each shell command, edit, tool call and fetch, and remember no grant", () => {
    const config = cursorAgentConfig("/vault/acct/home/.grok");
    expect(config).toContain("[ui]\nremember_tool_approvals = false");
    expect(config).toContain(
      [
        "[permission]",
        "rules = [",
        '  { action = "ask", tool = "bash" },',
        '  { action = "ask", tool = "edit" },',
        '  { action = "ask", tool = "mcp" },',
        '  { action = "ask", tool = "webfetch" },',
        "]",
      ].join("\n"),
    );
  });

  it("hides the skills the program ships and caches in the account's own folder", () => {
    const home = join(scratchDir("cursor-account-"), "home");
    ensureCursorAgentHome(home);
    const config = readFileSync(join(home, ".grok", "config.toml"), "utf8");
    // A TOML basic string of the cache's path, its backslashes escaped on Windows.
    const cache = JSON.stringify(join(home, ".grok", "bundled", "skills"));
    expect(config).toContain(`[skills]\nignore = [${cache}]`);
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
  });

  // Intent: a maintainer's review of outside request #379 - on Windows a
  // crewmate's commands see the person's own profile folder. The program
  // there runs in the person's profile, its own folder alone the account's.
  it("keeps the person's profile folder and home on Windows, where no account's shell gives them back", () => {
    expect(
      cursorAgentEnv(
        {
          USERPROFILE: "C:\\Users\\Ada",
          HOME: "C:\\Users\\Ada",
          GROK_HOME: "C:\\Users\\Ada\\.grok",
        },
        "C:\\vault\\acct\\home",
        "win32",
      ),
    ).toEqual({
      USERPROFILE: "C:\\Users\\Ada",
      HOME: "C:\\Users\\Ada",
      GROK_HOME: join("C:\\vault\\acct\\home", ".grok"),
      GROK_DISABLE_AUTOUPDATER: "1",
    });
  });
});

/**
 * Intent: outside request #379 (`docs/cursor-agent-client.md`) - a crewmate's
 * commands keep the person's own git and ssh settings while the program
 * runs in the account's folder. Grok Build 2.0.15 gives each command its
 * own home and starts commands in the shell `SHELL` names, by its name, so
 * the account's shell is the one the program itself would pick. Running
 * the program in an app-owned folder keeps that shell's write inside the
 * account's folder too.
 */
describe("the shell a crewmate's commands run in", () => {
  it("is the person's zsh or bash, else zsh, then bash, from the search path, and none on Windows", () => {
    const root = scratchDir("cursor-shell-path-");
    const program = (folder: string, name: string) => {
      mkdirSync(join(root, folder), { recursive: true });
      writeFileSync(join(root, folder, name), "#!/bin/sh\n", { mode: 0o755 });
    };
    program("homebrew", "bash");
    program("system", "zsh");
    const path = [join(root, "homebrew"), join(root, "system")].join(delimiter);
    const homebrewBash = join(root, "homebrew", "bash");
    expect(personCommandShell({ SHELL: homebrewBash, PATH: path }, "linux")).toBe(homebrewBash);
    expect(personCommandShell({ SHELL: "/opt/homebrew/bin/fish", PATH: path }, "darwin")).toBe(
      join(root, "system", "zsh"),
    );
    // A SHELL left naming a removed bash gives way to one that runs.
    expect(personCommandShell({ SHELL: join(root, "gone", "bash"), PATH: path }, "darwin")).toBe(
      join(root, "system", "zsh"),
    );
    expect(personCommandShell({ PATH: join(root, "homebrew") }, "linux")).toBe(homebrewBash);
    expect(personCommandShell({ SHELL: "/bin/zsh", PATH: path }, "win32")).toBeUndefined();

    // With neither, commands keep the account's home: no shell is written.
    const accountHome = join(root, "acct", "home");
    const fishOnly = {
      HOME: "/Users/ada",
      SHELL: "/opt/homebrew/bin/fish",
      PATH: join(root, "none"),
    };
    expect(ensureCursorAgentShell(accountHome, fishOnly, "darwin")).toBeUndefined();
    expect(existsSync(join(accountHome, ".infinitary"))).toBe(false);
  });

  // No account shell is written on Windows, and a link to a folder there is a junction.
  it.skipIf(process.platform === "win32")(
    "is written only in the account's own folders, never through a link or another name of a file outside it, and removes nothing standing in their place",
    () => {
      const root = scratchDir("cursor-shell-contained-");
      const zsh = join(root, "bin", "zsh");
      mkdirSync(join(root, "bin"));
      writeFileSync(zsh, "#!/bin/sh\n", { mode: 0o755 });
      const person = { HOME: "/Users/ada", SHELL: zsh };
      const outside = join(root, "outside");
      mkdirSync(join(outside, "shell"), { recursive: true });
      const sentinel = join(outside, "shell", "zsh");
      writeFileSync(sentinel, "the person's own file\n");
      const unchanged = () => {
        expect(readFileSync(sentinel, "utf8")).toBe("the person's own file\n");
        expect(readdirSync(join(outside, "shell"))).toEqual(["zsh"]);
      };

      // The account's app folder is a link to a folder outside the account,
      // then a file: each refuses and stays as it was.
      const linked = join(root, "linked", "home");
      mkdirSync(linked, { recursive: true });
      symlinkSync(outside, join(linked, ".infinitary"));
      expect(() => ensureCursorAgentShell(linked, person, "darwin")).toThrow(/EEXIST/);
      expect(lstatSync(join(linked, ".infinitary")).isSymbolicLink()).toBe(true);
      unchanged();
      const filed = join(root, "filed", "home");
      mkdirSync(filed, { recursive: true });
      writeFileSync(join(filed, ".infinitary"), "a file of someone's\n");
      expect(() => ensureCursorAgentShell(filed, person, "darwin")).toThrow(/EEXIST/);
      expect(readFileSync(join(filed, ".infinitary"), "utf8")).toBe("a file of someone's\n");

      // A folder where the script goes refuses, and keeps what it holds.
      const foldered = join(root, "foldered", "home");
      mkdirSync(join(foldered, ".infinitary", "shell", "zsh"), { recursive: true });
      writeFileSync(join(foldered, ".infinitary", "shell", "zsh", "kept"), "kept\n");
      expect(() => ensureCursorAgentShell(foldered, person, "darwin")).toThrow(/EISDIR/);
      expect(readFileSync(join(foldered, ".infinitary", "shell", "zsh", "kept"), "utf8")).toBe(
        "kept\n",
      );
      expect(readdirSync(join(foldered, ".infinitary", "shell"))).toEqual(["zsh"]);

      // A home with none of them gets the script, giving the person's home.
      const fresh = join(root, "fresh", "home");
      mkdirSync(fresh, { recursive: true });
      const written = ensureCursorAgentShell(fresh, person, "darwin");
      expect(written).toBe(join(fresh, ".infinitary", "shell", "zsh"));
      expect(readFileSync(written ?? "", "utf8")).toContain("HOME='/Users/ada'");

      // The script's own name is a link to, then another name of, a file outside.
      for (const place of [symlinkSync, linkSync]) {
        const home = join(root, place.name, "home");
        mkdirSync(join(home, ".infinitary", "shell"), { recursive: true });
        place(sentinel, join(home, ".infinitary", "shell", "zsh"));
        const path = ensureCursorAgentShell(home, person, "darwin") ?? "";
        expect(lstatSync(path).isFile()).toBe(true);
        expect(lstatSync(path).nlink).toBe(1);
        expect(lstatSync(path).mode & 0o777).toBe(0o700);
        expect(readFileSync(path, "utf8")).toContain(`exec '${zsh}' "$@"`);
        expect(readdirSync(join(home, ".infinitary", "shell"))).toEqual(["zsh"]);
        unchanged();
      }
    },
  );
});
