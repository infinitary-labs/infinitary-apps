import { describe, expect, it } from "vitest";
import { type CaptainConnection, captainAxi } from "./captainCommands";

/** The feed is read oldest first; `--limit` keeps the newest lines (issue 3127). */
const feed = [
  { kind: "info", text: "Started", at: 1000, taskKey: "DEMO-1" },
  { kind: "info", text: "Other", at: 2000, taskKey: "DEMO-2" },
  { kind: "info", text: "Checks passed", at: 3000, taskKey: "DEMO-1" },
  { kind: "ok", text: "Merged", at: 4000, taskKey: "DEMO-1" },
];

const connection = {
  call: async () => ({ kind: "answer", answer: { data: { value: feed } } }),
} as unknown as CaptainConnection;

async function activity(flags: Record<string, string | boolean>) {
  const command = captainAxi("0.0.0", async () => connection).commands.activity;
  if (!command) throw new Error("the command has no activity noun");
  const out = await command.run(
    { positional: [], flags: { "--json": true, ...flags } },
    connection,
  );
  return JSON.parse(out as string) as {
    activity: { text: string }[];
    count: string;
  };
}

describe("the activity command's limit", () => {
  it("returns the newest line of a task for --limit 1", async () => {
    const out = await activity({ "--task": "DEMO-1", "--limit": "1" });
    expect(out.activity.map((row) => row.text)).toEqual(["Merged"]);
    expect(out.count).toBe("1 of 3");
  });

  it("keeps the newest lines in oldest-first order for a larger limit", async () => {
    const out = await activity({ "--task": "DEMO-1", "--limit": "2" });
    expect(out.activity.map((row) => row.text)).toEqual(["Checks passed", "Merged"]);
  });
});
