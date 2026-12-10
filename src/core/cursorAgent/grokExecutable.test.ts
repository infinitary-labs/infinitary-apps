import { describe, expect, it } from "vitest";
import { resolveGrokExecutable } from "./grokExecutable";

/**
 * Intent: outside request #379, with `docs/cursor-agent-client.md` - the app
 * finds the installed program on macOS, Linux and Windows. The folders are where Grok Build's own installers put the
 * program: `install.sh` puts `grok` in `~/.grok/bin` (or `$GROK_HOME/bin`)
 * and links it from `~/.local/bin`; `install.ps1` puts `grok.exe` in
 * `%USERPROFILE%\.grok\bin` (or `%GROK_HOME%\bin`).
 */

/** A disk holding these files; Windows compares them case-insensitively. */
function disk(files: readonly string[], windows = false) {
  const fold = (path: string) => (windows ? path.toLowerCase() : path);
  const held = new Set(files.map(fold));
  const probed: string[] = [];
  return {
    probed,
    isExecutable: (candidate: string) => {
      probed.push(candidate);
      return held.has(fold(candidate));
    },
  };
}

const MAC_ENV: NodeJS.ProcessEnv = {
  HOME: "/Users/ada",
  PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
};

const WINDOWS_ENV: NodeJS.ProcessEnv = {
  USERPROFILE: "C:\\Users\\Ada Lovelace",
  PATH: "C:\\Windows\\System32;C:\\Windows",
};

describe("finding Grok Build on macOS and Linux", () => {
  it("finds the installer's link in ~/.local/bin when the search path lacks it", () => {
    const found = disk(["/Users/ada/.local/bin/grok"]);
    expect(resolveGrokExecutable(MAC_ENV, { platform: "darwin", ...found })).toBe(
      "/Users/ada/.local/bin/grok",
    );
  });

  it("checks the program's own folder first, under GROK_HOME when the person set one", () => {
    const own = disk(["/Users/ada/.grok/bin/grok", "/Users/ada/.local/bin/grok"]);
    expect(resolveGrokExecutable(MAC_ENV, { platform: "darwin", ...own })).toBe(
      "/Users/ada/.grok/bin/grok",
    );
    const moved = disk(["/srv/grok/bin/grok"]);
    expect(
      resolveGrokExecutable(
        { ...MAC_ENV, GROK_HOME: "/srv/grok" },
        { platform: "linux", ...moved },
      ),
    ).toBe("/srv/grok/bin/grok");
    expect(moved.probed).not.toContain("/Users/ada/.grok/bin/grok");
  });

  it("falls back to Homebrew, /usr/local/bin and then the search path, and finds nothing when none holds it", () => {
    const brew = disk(["/opt/homebrew/bin/grok"]);
    expect(resolveGrokExecutable(MAC_ENV, { platform: "darwin", ...brew })).toBe(
      "/opt/homebrew/bin/grok",
    );
    const onPath = disk(["/home/ada/tools/grok"]);
    expect(
      resolveGrokExecutable(
        { HOME: "/home/ada", PATH: "/usr/bin:/home/ada/tools" },
        { platform: "linux", ...onPath },
      ),
    ).toBe("/home/ada/tools/grok");
    const none = disk([]);
    expect(resolveGrokExecutable(MAC_ENV, { platform: "darwin", ...none })).toBeUndefined();
    // Cursor's older command-line program's names are never taken for it.
    expect(none.probed.some((path) => /cursor-agent|\/agent$/.test(path))).toBe(false);
  });

  it("never runs a copy inside an app's archive", () => {
    const inside = "/Applications/Infinitary.app/Contents/Resources/app.asar/bin";
    const found = disk([`${inside}/grok`]);
    expect(
      resolveGrokExecutable({ ...MAC_ENV, PATH: inside }, { platform: "darwin", ...found }),
    ).toBeUndefined();
  });
});

describe("finding Grok Build on Windows", () => {
  it("finds grok.exe in %USERPROFILE%\\.grok\\bin and never checks the Mac and Linux folders", () => {
    const installed = "C:\\Users\\Ada Lovelace\\.grok\\bin\\grok.exe";
    const found = disk([installed], true);
    expect(resolveGrokExecutable(WINDOWS_ENV, { platform: "win32", ...found })).toBe(installed);
    expect(found.probed.some((path) => /\.local|homebrew|\/usr\/local/.test(path))).toBe(false);
  });

  it("checks %GROK_HOME%\\bin when the person set one, then the search path", () => {
    const found = disk(["D:\\Grok\\bin\\grok.exe"], true);
    expect(
      resolveGrokExecutable(
        { ...WINDOWS_ENV, GROK_HOME: "D:\\Grok" },
        { platform: "win32", ...found },
      ),
    ).toBe("D:\\Grok\\bin\\grok.exe");
    const onPath = disk(["E:\\Tools\\grok.exe"], true);
    expect(
      resolveGrokExecutable(
        { ...WINDOWS_ENV, PATH: `${WINDOWS_ENV.PATH};E:\\Tools` },
        { platform: "win32", ...onPath },
      ),
    ).toBe("E:\\Tools\\grok.exe");
    expect(onPath.probed[0]).toBe("C:\\Users\\Ada Lovelace\\.grok\\bin\\grok.exe");
  });
});
