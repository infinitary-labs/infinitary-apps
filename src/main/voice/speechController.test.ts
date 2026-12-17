import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import type { SpeechResult } from "./macSpeech";
import { SpeechController } from "./speechController";

class Window extends EventEmitter {
  webContents = new EventEmitter();
  focused = true;
  isFocused(): boolean {
    return this.focused;
  }
  blur(): void {
    this.focused = false;
    this.emit("blur");
  }
}

// INA-21: speech stays on the opted-in foreground Mac and stops when it leaves.
describe("local speech ownership", () => {
  it("refuses speech unless the setting, presence, and sender window permit it", async () => {
    let enabled = false;
    let away = false;
    const started: string[] = [];
    const controller = new SpeechController(
      {
        say: async (text) => {
          started.push(text);
          return "finished";
        },
        stop: () => {},
      },
      () => enabled && !away,
    );
    const window = new Window();
    await controller.speak(window, "The report is ready.");
    enabled = true;
    away = true;
    await controller.speak(window, "The report is ready.");
    away = false;
    window.focused = false;
    await controller.speak(window, "The report is ready.");
    expect(started).toEqual([]);
    window.focused = true;
    await controller.speak(window, "The report is ready.");
    expect(started).toEqual(["The report is ready."]);
  });

  it("does not let a different window stop the foreground reply", async () => {
    let finish: ((value: SpeechResult) => void) | undefined;
    let stops = 0;
    const controller = new SpeechController(
      {
        say: () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
        stop: () => {
          stops += 1;
          finish?.("cancelled");
        },
      },
      () => true,
    );
    const owner = new Window();
    const other = new Window();
    const result = controller.speak(owner, "The report is ready.");
    controller.stopFor(other);
    expect(stops).toBe(0);
    controller.stopFor(owner);
    expect(await result).toBe("cancelled");
    expect(stops).toBe(1);
  });

  it("cancels the owner when its main document reloads or renderer exits", async () => {
    for (const event of ["did-start-navigation", "render-process-gone"] as const) {
      let finish: ((value: SpeechResult) => void) | undefined;
      let stopped = false;
      const controller = new SpeechController(
        {
          say: () =>
            new Promise((resolve) => {
              finish = resolve;
            }),
          stop: () => {
            stopped = true;
            finish?.("cancelled");
          },
        },
        () => true,
      );
      const window = new Window();
      const result = controller.speak(window, "The report is ready.");
      if (event === "did-start-navigation")
        window.webContents.emit(event, {}, "app://home", false, true);
      else window.webContents.emit(event, {});
      expect(stopped).toBe(true);
      expect(await result).toBe("cancelled");
    }
  });

  it("cancels the owner when the window loses focus", async () => {
    let finish: ((value: SpeechResult) => void) | undefined;
    let stops = 0;
    const controller = new SpeechController(
      {
        say: () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
        stop: () => {
          stops += 1;
          finish?.("cancelled");
        },
      },
      () => true,
    );
    const window = new Window();
    const result = controller.speak(window, "The report is ready.");
    window.blur();
    expect(await result).toBe("cancelled");
    expect(stops).toBe(1);
  });
});
