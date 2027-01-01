import { describe, expect, it } from "vitest";
import type { ApiRoute } from "./api";
import { guardApiWrite, MERGE_WRITE_REFUSAL } from "./apiWriteGuard";
import { ForgeError } from "./forge";

const route = (rest: string): ApiRoute => ({
  method: "DELETE",
  write: true,
  path: `/repos/examples/meter/${rest}`,
  rest,
  rerun: false,
  own: true,
});

// The working branch is protected with the same refusal as the default branch.
describe("guardApiWrite working branch", () => {
  it("refuses deleting the working branch and still allows another branch", async () => {
    const protect = () => Promise.resolve(["staging"]);
    const readDefault = () => Promise.resolve("main");
    await expect(
      guardApiWrite("github", route("git/refs/heads/staging"), undefined, readDefault, protect),
    ).rejects.toMatchObject({
      failure: "refused",
      message: MERGE_WRITE_REFUSAL,
    });
    await expect(
      guardApiWrite("github", route("git/refs/heads/feature"), undefined, readDefault, protect),
    ).resolves.toBeUndefined();
  });

  it("still refuses the default branch when no working branch is set", async () => {
    await expect(
      guardApiWrite("github", route("git/refs/heads/main"), undefined, () =>
        Promise.resolve("main"),
      ),
    ).rejects.toBeInstanceOf(ForgeError);
  });
});

// A first commit's way in opens no other default-branch write (docs/forge.md,
// "Merges and the default branch use the merge card"): a blank branch names none.
describe("guardApiWrite blank branch", () => {
  it.each([
    ["github", "PUT", "/repos/examples/meter/contents/README.md", "contents/README.md"],
    ["bitbucket", "POST", "/repositories/examples/meter/src", "src"],
    [
      "bitbucket-data-center",
      "PUT",
      "/api/1.0/projects/EX/repos/meter/browse/README.md",
      "api/browse/README.md",
    ],
  ] as const)(
    "refuses a %s file write that leaves the branch blank",
    async (kind, method, path, rest) => {
      const write: ApiRoute = { method, write: true, path, rest, rerun: false, own: false };
      await expect(
        guardApiWrite(kind, write, { branch: "" }, () => Promise.resolve("main")),
      ).rejects.toMatchObject({ failure: "refused", message: MERGE_WRITE_REFUSAL });
    },
  );
});
