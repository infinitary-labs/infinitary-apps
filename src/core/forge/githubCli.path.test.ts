import { describe, expect, it } from "vitest";
import { isGitHubCliPath, normalizeGitHubCliPath } from "./githubCli";

describe("the program path a GitHub CLI sign-in keeps", () => {
  // A drive path is relative to the working directory on Linux and macOS, so
  // only Windows may keep one; its backslashes stay out, the helper cannot read them back.
  it("takes a forward-slash drive path on Windows only", () => {
    expect(isGitHubCliPath("C:/Program Files/GitHub CLI/gh.exe", "win32")).toBe(true);
    expect(isGitHubCliPath("C:/Program Files/GitHub CLI/gh.exe", "linux")).toBe(false);
    expect(isGitHubCliPath("C:/Program Files/GitHub CLI/gh.exe", "darwin")).toBe(false);
    expect(isGitHubCliPath("C:\\Program Files\\GitHub CLI\\gh.exe", "win32")).toBe(false);
    expect(isGitHubCliPath("/usr/local/bin/gh", "linux")).toBe(true);
  });

  it("writes a Windows path with forward slashes and leaves a Unix path alone", () => {
    expect(normalizeGitHubCliPath("C:\\Program Files\\GitHub CLI\\gh.exe", "win32")).toBe(
      "C:/Program Files/GitHub CLI/gh.exe",
    );
    expect(normalizeGitHubCliPath("C:\\Program Files\\GitHub CLI\\gh.exe", "linux")).toBe(
      "C:\\Program Files\\GitHub CLI\\gh.exe",
    );
    expect(normalizeGitHubCliPath("/usr/local/bin/gh", "linux")).toBe("/usr/local/bin/gh");
  });
});
