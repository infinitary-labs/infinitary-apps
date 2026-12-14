import { execFileSync } from "node:child_process";
import { hostEnv } from "@core/hostEnv";

/**
 * Git in a scratch folder a test commits to, apart from the person's own
 * setup: no global, system or environment-given config and no template
 * folder, so none of their hooks or commit signers runs, signing off on
 * each commit besides, and a fixed name on each commit.
 */
export function scratchGit(folder: string): (...args: string[]) => string {
  const env = hostEnv({
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_COUNT: "0",
    // Empty names no template folder, so `git init` copies none from an `init.templateDir` or this variable.
    GIT_TEMPLATE_DIR: "",
    GIT_AUTHOR_NAME: "Step",
    GIT_AUTHOR_EMAIL: "step@example.com",
    GIT_COMMITTER_NAME: "Step",
    GIT_COMMITTER_EMAIL: "step@example.com",
  });
  return (...args) =>
    execFileSync(
      "git",
      ["-C", folder, "-c", "commit.gpgSign=false", "-c", "tag.gpgSign=false", ...args],
      { env, encoding: "utf8" },
    ).trim();
}
