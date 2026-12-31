import { describe, expect, it } from "vitest";
import { columnNames, tmpUserData } from "../../../tests/helpers/migrations";
import { DATABASE_VERSION, openDatabase } from "./db";
import { ProjectStore } from "./projectStore";

/**
 * A project's Account (docs/saved-data/project-account.md): projects saved
 * before the setting existed read as no account fixed, and a fixed account
 * is kept across a reopen.
 */
describe("the project account column", () => {
  it("leaves every project saved before it with no account fixed and keeps one fixed afterwards", () => {
    const dir = tmpUserData();
    const before = openDatabase(dir, DATABASE_VERSION - 1);
    expect(columnNames(before, "projects")).not.toContain("account");
    before
      .prepare(
        "INSERT INTO projects (id, key, name, kind, next_seq, created_at) VALUES ('p-old', 'OBS', 'observatory', 'project', 1, 1)",
      )
      .run();
    before.close();

    const upgraded = openDatabase(dir);
    expect(columnNames(upgraded, "projects")).toContain("account");
    const store = new ProjectStore(upgraded);
    expect(store.get("p-old")?.account).toBeUndefined();
    expect(store.setAccount("p-old", "claude-b@device-2")).toBe(true);
    upgraded.close();

    const reopened = openDatabase(dir);
    expect(new ProjectStore(reopened).get("p-old")?.account).toBe("claude-b@device-2");
    reopened.close();
  });
});
