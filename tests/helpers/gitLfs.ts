import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { vi } from "vitest";
import { git } from "../../src/core/workspace/git";
import { cleanGitEnv } from "./gitHttpHost";
import { scratchDir } from "./scratchDirs";

/** Whether Git LFS is installed; a case that needs it is skipped without it. */
export const hasLfs = (() => {
  try {
    execFileSync("git", ["lfs", "version"], { stdio: "ignore", env: cleanGitEnv() });
    return true;
  } catch {
    return false;
  }
})();

/** This run's git fills in Git LFS files, by settings of its own. */
export function withGitLfs(): void {
  const settings = join(scratchDir("infinitary-git-lfs-"), "gitconfig");
  writeFileSync(
    settings,
    [
      '[filter "lfs"]',
      "\tclean = git-lfs clean -- %f",
      "\tsmudge = git-lfs smudge -- %f",
      "\tprocess = git-lfs filter-process",
      "\trequired = true",
      "",
    ].join("\n"),
  );
  vi.stubEnv("GIT_CONFIG_GLOBAL", settings);
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
}

/** Commits a logo whose content `origin` gets too, which a checkout can then always fill in. */
export async function logoAtOrigin(
  repo: string,
  commit: (repo: string, message: string) => Promise<unknown>,
): Promise<void> {
  writeFileSync(join(repo, ".gitattributes"), "*.psd filter=lfs diff=lfs merge=lfs -text\n");
  writeFileSync(join(repo, "logo.psd"), "the logo itself\n");
  await commit(repo, "feat: logo");
  await git(repo, ["lfs", "push", "--all", "origin", "main"]);
  await git(repo, ["push", "--quiet", "origin", "main"]);
}
