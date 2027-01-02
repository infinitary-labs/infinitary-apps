import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { withSystemTempRoot } from "./watchRoots";

describe("withSystemTempRoot", () => {
  it("adds the system temporary folder as an unlabeled root after the app's own", () => {
    const roots = [{ path: "/app/data", location: { kind: "app-data" as const } }];
    const watched = withSystemTempRoot(roots);
    expect(watched).toEqual([...roots, { path: tmpdir() }]);
    expect(watched.at(-1)?.location).toBeUndefined();
    expect(roots).toEqual([{ path: "/app/data", location: { kind: "app-data" } }]);
  });
});
