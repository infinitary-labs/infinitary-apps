import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { programOnSearchPathLater } from "./userBin";

// A program the app runs by name, such as FFmpeg for a video's frames, is
// found on a Windows PC as Windows finds it: with the endings PATHEXT names.
describe("programOnSearchPathLater", () => {
  function folderWith(file: string): string {
    const dir = scratchDir("infinitary-search-path-");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, file), "", { mode: 0o755 });
    return dir;
  }

  it("finds ffmpeg.exe for ffmpeg on Windows, by PATHEXT", async () => {
    const dir = folderWith("ffmpeg.exe");
    expect(
      await programOnSearchPathLater("ffmpeg", { PATH: dir, PATHEXT: ".COM;.EXE" }, "win32"),
    ).toBe(join(dir, "ffmpeg.exe"));
  });

  it("finds a program named as it is elsewhere, and only that name", async () => {
    const dir = folderWith("ffmpeg");
    const exe = folderWith("ffmpeg.exe");
    expect(await programOnSearchPathLater("ffmpeg", { PATH: `${exe}:${dir}` }, "linux")).toBe(
      join(dir, "ffmpeg"),
    );
    expect(await programOnSearchPathLater("ffmpeg", { PATH: exe }, "linux")).toBeUndefined();
  });
});
