import { describe, expect, it } from "vitest";
import { nearestHolding } from "./nearestHolding";

/**
 * A new project in a subfolder is proposed the account of the nearest
 * project that holds it, so a project inside a project reads its own holder,
 * not the outer one (docs/subscriptions-tab.md, "A project's Account").
 */
const same = (path: string) => path;
const repos = [{ path: "/work/outer" }, { path: "/work/outer/inner" }, { path: "/work/beside" }];

describe("the repository that holds a folder", () => {
  it("is the deepest one when several hold it", () => {
    expect(nearestHolding(repos, "/work/outer/inner/new", same)).toEqual({
      path: "/work/outer/inner",
    });
  });

  it("is the outer one for a folder only it holds", () => {
    expect(nearestHolding(repos, "/work/outer/other", same)).toEqual({ path: "/work/outer" });
  });

  it("is none for a repository's own folder, a sibling name sharing its prefix or a folder beside", () => {
    expect(nearestHolding([{ path: "/work/outer" }], "/work/outer", same)).toBeUndefined();
    expect(nearestHolding(repos, "/work/outer-two/new", same)).toBeUndefined();
    expect(nearestHolding(repos, "/elsewhere/new", same)).toBeUndefined();
  });

  it("reads paths as the given real path names them", () => {
    const real = (path: string) => path.replace("/link", "/work");
    expect(nearestHolding(repos, "/link/outer/new", real)).toEqual({ path: "/work/outer" });
  });
});
