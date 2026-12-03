import { describe, expect, it } from "vitest";
import { processRoots } from "../placed/processRoots";
import {
  recordTaskOwnership,
  recordTaskGroup,
  getTaskOwnedProcesses,
  getTaskOwnedGroups,
  isProcessOwnedByTask,
  isGroupOwnedByTask,
} from "./leftoverPrograms";

describe("task ownership tracking", () => {
  it("records task ownership for a process", () => {
    const pid = process.pid;
    const taskId = "test-task-123";

    const release = recordTaskOwnership(pid, taskId);

    expect(getTaskOwnedProcesses().get(pid)).toBe(taskId);
    expect(isProcessOwnedByTask(pid, taskId)).toBe(true);

    release();
    expect(getTaskOwnedProcesses().get(pid)).toBeUndefined();
    expect(isProcessOwnedByTask(pid, taskId)).toBe(false);
  });

  it("records task ownership for a process group", () => {
    const groupPid = 12345;
    const taskId = "test-task-456";
    const started = "Mon Jan 01 2024 00:00:00 GMT+0000";

    const release = recordTaskGroup(groupPid, taskId, started);

    const groups = getTaskOwnedGroups();
    expect(groups.get(groupPid)).toEqual({ owner: taskId, started });

    release();
    expect(getTaskOwnedGroups().get(groupPid)).toBeUndefined();
  });

  it("prevents conflicts when ownership is released and reassigned", () => {
    const pid = process.pid + 1;
    const task1 = "task-1";
    const task2 = "task-2";

    const release1 = recordTaskOwnership(pid, task1);
    expect(isProcessOwnedByTask(pid, task1)).toBe(true);
    expect(isProcessOwnedByTask(pid, task2)).toBe(false);

    release1();
    expect(isProcessOwnedByTask(pid, task1)).toBe(false);

    // After release, pid can be reassigned to another task
    const release2 = recordTaskOwnership(pid, task2);
    expect(isProcessOwnedByTask(pid, task2)).toBe(true);
    expect(isProcessOwnedByTask(pid, task1)).toBe(false);

    release2();
  });

  it("handles group ownership with exact started time matching", () => {
    const group = 54321;
    const task = "task-group";
    const exactTime = "Mon Jan 01 2024 00:00:00 GMT+0000";
    const differentTime = "Tue Jan 02 2024 00:00:00 GMT+0000";

    const release = recordTaskGroup(group, task, exactTime);

    expect(isGroupOwnedByTask(group, task, exactTime)).toBe(true);
    // Different started time means not owned by this task
    expect(isGroupOwnedByTask(group, task, differentTime)).toBe(false);

    release();
    expect(isGroupOwnedByTask(group, task, exactTime)).toBe(false);
  });

  it("supports multiple concurrent task ownership records", () => {
    const pids = [1001, 1002, 1003];
    const taskIds = ["task-1", "task-2", "task-3"];
    const records: Array<{ pid: number; release: () => void }> = [];

    try {
      for (let i = 0; i < pids.length; i++) {
        records.push({
          pid: pids[i],
          release: recordTaskOwnership(pids[i], taskIds[i]),
        });
      }

      for (let i = 0; i < pids.length; i++) {
        expect(isProcessOwnedByTask(pids[i], taskIds[i])).toBe(true);
        // Verify it's not owned by other tasks
        for (let j = 0; j < pids.length; j++) {
          if (i !== j) {
            expect(isProcessOwnedByTask(pids[i], taskIds[j])).toBe(false);
          }
        }
      }

      // Release one and verify it's no longer owned
      records[1].release();
      expect(isProcessOwnedByTask(pids[1], taskIds[1])).toBe(false);
      // Others remain
      expect(isProcessOwnedByTask(pids[0], taskIds[0])).toBe(true);
      expect(isProcessOwnedByTask(pids[2], taskIds[2])).toBe(true);
    } finally {
      for (const record of records) {
        try {
          record.release();
        } catch {
          // Already released
        }
      }
    }
  });
});

describe("task ownership for cleanup verification", () => {
  it("enables verification that process belongs to specific task", () => {
    const pid = process.pid + 100;
    const taskId = "cleanup-test-task";

    const release = recordTaskOwnership(pid, taskId);

    try {
      // Process should be verified as owned by the task
      expect(isProcessOwnedByTask(pid, taskId)).toBe(true);

      // Verify it's NOT owned by a different task
      expect(isProcessOwnedByTask(pid, "another-task")).toBe(false);
    } finally {
      release();
    }
  });

  it("enables verification that process group belongs to specific task", () => {
    const group = 67890;
    const taskId = "group-cleanup-test";
    const started = "Wed Jan 03 2024 00:00:00 GMT+0000";

    const release = recordTaskGroup(group, taskId, started);

    try {
      expect(isGroupOwnedByTask(group, taskId, started)).toBe(true);
      expect(isGroupOwnedByTask(group, "different-task", started)).toBe(false);
    } finally {
      release();
    }
  });
});

describe("process roots integration", () => {
  it("processRoots maintains separate ownership and group registries", () => {
    const processPid = process.pid + 200;
    const groupId = 11111;
    const taskPid = "process-task";
    const taskGroup = "group-task";

    // Record process ownership
    const processRelease = processRoots.add(processPid, taskPid);
    // Record group ownership
    const groupRelease = processRoots.addGroup(groupId, taskGroup, "Thu Jan 04 2024 00:00:00 GMT+0000");

    try {
      // Process registry should contain process ownership
      expect(processRoots.read().get(processPid)).toBe(taskPid);
      // Group registry should contain group ownership
      expect(processRoots.readGroups().get(groupId)).toEqual({
        owner: taskGroup,
        started: expect.any(String),
      });
    } finally {
      processRelease();
      groupRelease();
    }
  });
});
