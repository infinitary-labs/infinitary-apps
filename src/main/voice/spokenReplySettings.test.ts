import { join } from "node:path";
import { answerSpokenReplies } from "@shared/windowAnswer";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { SpokenReplySettings } from "./spokenReplySettings";

// INA-21 limits spoken replies to supported Macs.
describe("spoken reply settings", () => {
  it("refuses the setting on an unsupported computer", () => {
    const settings = new SpokenReplySettings(
      join(scratchDir("spoken-setting-"), "setting.json"),
      () => "win32",
    );
    expect(settings.get()).toBe(false);
    expect(() => answerSpokenReplies(settings, "inf:spoken-replies:set", [true])).toThrow(
      "Spoken replies are not available on this computer.",
    );
    expect(settings.get()).toBe(false);
  });
});
