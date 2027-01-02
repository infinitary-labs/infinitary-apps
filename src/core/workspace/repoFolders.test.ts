import { expect, it } from "vitest";
import { sameProject } from "./repoFolders";

// A Bitbucket Data Center server's https address names the project's owner `scm/<key>` and its ssh
// address `<key>` (docs/forge.md, "Bitbucket Data Center").
it("reads a Bitbucket Data Center repository's https and ssh addresses as one project", () => {
  const known = [{ host: "git.acme.example", kind: "bitbucket" as const }];
  const https = "https://git.acme.example/scm/lab/meter.git";
  const same = (other: string) => sameProject(https, other, known);
  expect(same("ssh://git@git.acme.example:7999/lab/meter.git")).toBe(true);
  expect(same("ssh://git@git.acme.example:7999/LAB/meter.git")).toBe(true);
  expect(same("ssh://git@git.acme.example:7999/lab/gauge.git")).toBe(false);
  expect(same("ssh://git@git.acme.example:7999/~lab/meter.git")).toBe(false);
});
