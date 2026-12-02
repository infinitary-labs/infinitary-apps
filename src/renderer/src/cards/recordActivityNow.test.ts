// The plan's two record-card checks: a part whose parent the board lists reads
// no parent record, and Activity starts with Now only for an active task.
import { describe, expect, it } from "vitest";
import { activityNowShown } from "./RecordCard";
import { parentRecordWanted } from "./taskLinks";

describe("a part's parent key", () => {
  it("reads the parent's record only once the board is read and lacks the parent", () => {
    expect(parentRecordWanted("t-parent", "SCR-1", true)).toBe(false);
    expect(parentRecordWanted("t-parent", undefined, false)).toBe(false);
    expect(parentRecordWanted("t-parent", undefined, true)).toBe(true);
    expect(parentRecordWanted(null, undefined, true)).toBe(false);
  });
});

describe("the Now row on Activity", () => {
  it("shows while the task is active and not at all once it is closed", () => {
    expect(activityNowShown({ status: "active" }, false)).toBe(true);
    expect(activityNowShown({ status: "done" }, false)).toBe(false);
    expect(activityNowShown({ status: "dropped" }, false)).toBe(false);
    expect(activityNowShown({ status: "open" }, false)).toBe(false);
    expect(activityNowShown({ status: "active" }, true)).toBe(false);
  });
});
