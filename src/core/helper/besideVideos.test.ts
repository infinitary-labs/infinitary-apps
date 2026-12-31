import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { PlacedSpec } from "@shared/work";
import { describe, expect, it } from "vitest";
import { playsClip } from "../../../tests/helpers/grokVideoWorld";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { PlanRefusals } from "../image/imageService";
import type { SessionBinding } from "../session/session";
import { VideoRequests } from "../video/videoRequests";
import { conversationVideos } from "./besideVideos";

/**
 * A crewmate's `generate_video` beside it on a computer that runs work binds
 * the Grok account it draws under the task's project and the account that
 * project fixed there (docs/subscriptions-tab.md, "A project's Account"), so
 * a project that fixed another provider's account makes no video on Grok.
 */
function asking(pin: Pick<PlacedSpec["binding"], "project" | "projectAccount">) {
  const root = scratchDir("beside-videos-");
  const cwd = join(root, "work");
  mkdirSync(cwd);
  const bound: PlacedSpec["binding"][] = [];
  const host = {
    mediaProbe: playsClip,
    videos: {
      requests: new VideoRequests(join(root, "data"), () => 1_000),
      accounts: async () => [
        { id: "acct-grok", providerId: "xai", enabled: true, kind: "subscription_oauth" as const },
      ],
      refusals: new PlanRefusals(),
    },
    bind: async (binding: PlacedSpec["binding"]): Promise<SessionBinding> => {
      bound.push(binding);
      throw new Error("the stand-in binds no session");
    },
  };
  const generate = conversationVideos(
    host,
    {
      tools: ["generate_video"],
      model: { provider: "xai", id: "grok-5" },
      binding: pin,
    } as unknown as Parameters<typeof conversationVideos>[1],
    {
      ask: async () => ({}),
      log: () => {},
      taskId: "task-1",
      binding: { backend: "pi", accountId: "acct-grok", runtime: {} } as unknown as SessionBinding,
      cwd,
      taskFolder: root,
    },
  );
  return { generate, bound };
}

describe("a video made beside the crewmate", () => {
  it("binds its Grok account under the task's project and the account that project fixed there", async () => {
    const { generate, bound } = asking({ project: "proj-p", projectAccount: "acct-there" });
    await generate?.({ path: "waves.mp4", prompt: "Waves on a dark beach" });
    expect(bound).toEqual([
      {
        backend: "pi",
        provider: "xai",
        accountId: "acct-grok",
        project: "proj-p",
        projectAccount: "acct-there",
      },
    ]);
  });

  it("binds as before for a project that fixed none", async () => {
    const { generate, bound } = asking({ project: "proj-q" });
    await generate?.({ path: "waves.mp4", prompt: "Waves on a dark beach" });
    expect(bound).toEqual([
      { backend: "pi", provider: "xai", accountId: "acct-grok", project: "proj-q" },
    ]);
  });
});
