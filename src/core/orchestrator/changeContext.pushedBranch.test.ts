import { expect, it } from "vitest";
import type { Forge } from "../forge";
import { ChangeContext } from "./changeContext";

// #2873: a merged change with no pull request links "to its merge commit, not its branch's compare
// page", and a version pushed after that merge is not on that commit.
it("links a version pushed after the merge to its branch's page, never the merged commit's", async () => {
  const project = "https://github.com/acme/meter";
  const compare = `${project}/compare/main...fm/meter`;
  const asked: string[] = [];
  const forge = {
    branchHead: async () => "b".repeat(40),
    branchPage: async (branch: string) => {
      asked.push(branch);
      return compare;
    },
  } as unknown as Forge;
  const pageKept = (prUrl: string) =>
    new ChangeContext({} as never)
      .pushedBranch(forge, "fm/meter", { changeLabel: "fm/meter", prUrl } as never)
      .then((change) => change?.url);
  expect(await pageKept(`${project}/commit/${"a".repeat(40)}`)).toBe(compare);
  expect(asked).toEqual(["fm/meter"]);
  expect(await pageKept(compare)).toBe(compare);
  expect(asked).toEqual(["fm/meter"]);
});
