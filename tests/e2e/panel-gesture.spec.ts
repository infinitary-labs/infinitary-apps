import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { scratchDir } from "../helpers/scratchDirs";
import { launchApp } from "./launch";

const require = createRequire(import.meta.url);
const bundled = createRequire(require.resolve("electron-vite"));
const esbuild: {
  build: (options: object) => Promise<{ outputFiles: { text: string }[] }>;
} = bundled("esbuild");

// A native frame action takes one genuine press from its own frame.
test("a frame cannot reuse a press or spend another frame's press", async () => {
  const gate = await esbuild.build({
    stdin: {
      contents: `import { guardFrameActivation } from './src/renderer/src/plugins/frames/frameActivation';
import { focusFrame, frameHoldsFocus, takeFrameGesture } from './src/renderer/src/plugins/frames/frameFocus';
window.testGestureGate = { guardFrameActivation, frameHoldsFocus, takeFrameGesture, focusFrame };`,
      resolveDir: process.cwd(),
      sourcefile: "gesture-gate.ts",
      loader: "ts",
    },
    alias: { "@shared": resolve("src/shared"), "@renderer": resolve("src/renderer/src") },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
  });
  const script = gate.outputFiles[0]?.text;
  if (!script) throw new Error("The gesture gate did not bundle");
  const fixtureDir = scratchDir("infinitary-gesture-fixture-");
  const preload = resolve(fixtureDir, "preload.cjs");
  const html = resolve(fixtureDir, "fixture.html");
  writeFileSync(html, "<title>Gesture gate fixture</title><body></body>");
  writeFileSync(
    preload,
    `
    const { contextBridge, ipcRenderer } = require('electron');
    contextBridge.exposeInMainWorld('infinitary', {
      plugins: { focusedFrame: () => ipcRenderer.invoke('gesture-fixture:focused-frame') },
    });
  `,
  );
  const launched = await launchApp({ withMockProvider: true });
  try {
    const { app } = launched;
    const opened = app.waitForEvent("window");
    await app.evaluate(
      ({ BrowserWindow, ipcMain }, { preload, html }) => {
        ipcMain.handle(
          "gesture-fixture:focused-frame",
          (event) => event.sender.focusedFrame?.name ?? null,
        );
        const window = new BrowserWindow({
          width: 800,
          height: 600,
          webPreferences: {
            sandbox: true,
            contextIsolation: true,
            enableBlinkFeatures: "WebShare",
            preload,
          },
        });
        Reflect.set(globalThis, "gestureFixtureWindow", window);
        void window.loadFile(html);
      },
      { preload, html },
    );
    const page = await opened;
    await page.waitForLoadState("domcontentloaded");
    await app.evaluate(async ({ BrowserWindow }, source) => {
      const window = BrowserWindow.getAllWindows().find(
        (item) => item.getTitle() === "Gesture gate fixture",
      );
      if (!window) throw new Error("The app window did not open");
      const frame = window.webContents.mainFrame;
      await frame.executeJavaScript(source, false);
      await frame.executeJavaScript(
        // biome-ignore lint/plugin/e2e-frame-door: The test creates the frames whose gesture boundary it checks.
        `
        window.testGestureResults = [];
        window.testPanelFocusResults = [];
        window.pageGestureActive = null;
        window.testGestureGate.guardFrameActivation();
        const overlay = document.createElement('div');
        overlay.id = 'gesture-test-overlay';
        overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:white;-webkit-app-region:no-drag';
        const shellButton = document.createElement('button');
        shellButton.textContent = 'Shell control';
        shellButton.style.cssText = 'position:absolute;top:330px;left:8px;width:180px;height:50px';
        shellButton.addEventListener('mousedown', event => event.preventDefault());
        shellButton.addEventListener('click', () => { window.pageGestureActive = navigator.userActivation.isActive; });
        overlay.append(shellButton);
        for (const name of ['gesture-a', 'gesture-b']) {
          const child = document.createElement('iframe');
          child.name = name;
          child.setAttribute('sandbox', 'allow-scripts');
          child.setAttribute('allow', "focus-without-user-activation 'none'");
          child.style.cssText = 'display:block;width:300px;height:150px;border:0';
          child.srcdoc = '<button style="width:180px;height:80px">Open attachment</button>';
          overlay.append(child);
        }
        document.body.append(overlay);
        window.addEventListener('message', async event => {
          if (event.data !== 'test-attachment-open' && event.data !== 'test-panel-focus') return;
          const child = [...overlay.querySelectorAll('iframe')].find(frame => frame.contentWindow === event.source);
          if (!child) return;
          if (event.data === 'test-panel-focus') {
            window.testPanelFocusResults.push({ name: child.name, accepted: await window.testGestureGate.frameHoldsFocus(() => child) });
            return;
          }
          try {
            const accepted = await window.testGestureGate.takeFrameGesture(() => child);
            window.testGestureResults.push({ name: child.name, accepted });
          } catch (error) {
            window.testGestureResults.push({ name: child.name, error: String(error) });
          }
        });
      `,
        false,
      );
    }, script);
    await expect
      .poll(async () =>
        app.evaluate(async ({ BrowserWindow }) => {
          const window = BrowserWindow.getAllWindows().find(
            (item) => item.getTitle() === "Gesture gate fixture",
          );
          if (!window) throw new Error("The app window did not open");
          const frames = window.webContents.mainFrame.framesInSubtree.filter((frame) =>
            frame.name.startsWith("gesture-"),
          );
          if (frames.length !== 2) return false;
          const ready = await Promise.all(
            frames.map((frame) =>
              frame.executeJavaScript("!!document.querySelector('button')", false),
            ),
          );
          return ready.every(Boolean);
        }),
      )
      .toBe(true);
    await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(
        (item) => item.getTitle() === "Gesture gate fixture",
      );
      if (!window) throw new Error("The app window did not open");
      const main = window.webContents.mainFrame;
      const a = main.framesInSubtree.find((frame) => frame.name === "gesture-a");
      if (!a) throw new Error("The first frame did not load");
      await a.executeJavaScript(
        `document.querySelector('button').addEventListener('click', () => parent.postMessage('test-attachment-open', '*'))`,
        false,
      );
      const b = main.framesInSubtree.find((frame) => frame.name === "gesture-b");
      if (!b) throw new Error("The second frame did not load");
      await b.executeJavaScript(
        `window.testPresses = 0; document.addEventListener('pointerdown', () => window.testPresses++)`,
        false,
      );
    });
    const frameBState = (expression: string) =>
      app.evaluate(async ({ BrowserWindow }, expression) => {
        const window = BrowserWindow.getAllWindows().find(
          (item) => item.getTitle() === "Gesture gate fixture",
        );
        if (!window) throw new Error("The gesture fixture window did not open");
        const b = window.webContents.mainFrame.framesInSubtree.find(
          (frame) => frame.name === "gesture-b",
        );
        if (!b) throw new Error("The second frame did not load");
        return b.executeJavaScript(expression, false);
      }, expression);
    const pressesInB = () => frameBState("window.testPresses");
    const results = () =>
      app.evaluate(async ({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows().find(
          (item) => item.getTitle() === "Gesture gate fixture",
        );
        if (!window) throw new Error("The app window did not open");
        const main = window.webContents.mainFrame;
        return (await main.executeJavaScript("window.testGestureResults", false)) as {
          name: string;
          accepted?: boolean;
          error?: string;
        }[];
      });
    await page.mouse.click(40, 350);
    await expect
      .poll(() =>
        app.evaluate(async ({ BrowserWindow }) => {
          const window = BrowserWindow.getAllWindows().find(
            (item) => item.getTitle() === "Gesture gate fixture",
          );
          if (!window) throw new Error("The gesture fixture window did not open");
          return window.webContents.mainFrame.executeJavaScript("window.pageGestureActive", false);
        }),
      )
      .toBe(true);
    await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(
        (item) => item.getTitle() === "Gesture gate fixture",
      );
      if (!window) throw new Error("The gesture fixture window did not open");
      await window.webContents.mainFrame.executeJavaScript(
        "window.pageGestureActive = null; document.querySelector('#gesture-test-overlay button').focus()",
        false,
      );
    });
    await page.keyboard.press("Enter");
    await expect
      .poll(() =>
        app.evaluate(async ({ BrowserWindow }) => {
          const window = BrowserWindow.getAllWindows().find(
            (item) => item.getTitle() === "Gesture gate fixture",
          );
          if (!window) throw new Error("The gesture fixture window did not open");
          return window.webContents.mainFrame.executeJavaScript("window.pageGestureActive", false);
        }),
      )
      .toBe(true);
    await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(
        (item) => item.getTitle() === "Gesture gate fixture",
      );
      if (!window) throw new Error("The gesture fixture window did not open");
      await window.webContents.mainFrame.executeJavaScript(
        "window.testGestureGate.focusFrame(document.querySelector('[name=gesture-a]'))",
        false,
      );
    });
    // A path gives Chromium's frame hit-test updates time to reach the pointer before the press.
    await page.mouse.move(40, 190, { steps: 20 });
    await expect
      .poll(() => frameBState("document.querySelector('button').matches(':hover')"))
      .toBe(true);
    await page.mouse.click(40, 190);
    await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(
        (item) => item.getTitle() === "Gesture gate fixture",
      );
      if (!window) throw new Error("The gesture fixture window did not open");
      const a = window.webContents.mainFrame.framesInSubtree.find(
        (frame) => frame.name === "gesture-a",
      );
      if (!a) throw new Error("The first frame did not load");
      await a.executeJavaScript("parent.postMessage('test-attachment-open', '*')", false);
    });
    await expect.poll(pressesInB).toBe(1);
    await expect.poll(results).toEqual([{ name: "gesture-a", accepted: false }]);
    await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(
        (item) => item.getTitle() === "Gesture gate fixture",
      );
      if (!window) throw new Error("The gesture fixture window did not open");
      const b = window.webContents.mainFrame.framesInSubtree.find(
        (frame) => frame.name === "gesture-b",
      );
      if (!b) throw new Error("The second frame did not load");
      await b.executeJavaScript("parent.postMessage('test-attachment-open', '*')", false);
    });
    await expect.poll(results).toEqual([
      { name: "gesture-a", accepted: false },
      { name: "gesture-b", accepted: true },
    ]);
    await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(
        (item) => item.getTitle() === "Gesture gate fixture",
      );
      if (!window) throw new Error("The gesture fixture window did not open");
      await window.webContents.mainFrame.executeJavaScript(
        "window.testGestureGate.focusFrame(document.querySelector('[name=gesture-a]'))",
        false,
      );
    });
    await page.mouse.click(40, 190);
    await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(
        (item) => item.getTitle() === "Gesture gate fixture",
      );
      if (!window) throw new Error("The gesture fixture window did not open");
      const a = window.webContents.mainFrame.framesInSubtree.find(
        (frame) => frame.name === "gesture-a",
      );
      if (!a) throw new Error("The first frame did not load");
      await a.executeJavaScript("parent.postMessage('test-panel-focus', '*')", false);
    });
    await expect.poll(pressesInB).toBe(2);
    await expect
      .poll(() =>
        app.evaluate(async ({ BrowserWindow }) => {
          const window = BrowserWindow.getAllWindows().find(
            (item) => item.getTitle() === "Gesture gate fixture",
          );
          if (!window) throw new Error("The gesture fixture window did not open");
          return window.webContents.mainFrame.executeJavaScript(
            "window.testPanelFocusResults",
            false,
          );
        }),
      )
      .toEqual([{ name: "gesture-a", accepted: false }]);
    await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(
        (item) => item.getTitle() === "Gesture gate fixture",
      );
      if (!window) throw new Error("The gesture fixture window did not open");
      const b = window.webContents.mainFrame.framesInSubtree.find(
        (frame) => frame.name === "gesture-b",
      );
      if (!b) throw new Error("The second frame did not load");
      await b.executeJavaScript("parent.postMessage('test-panel-focus', '*')", false);
    });
    await expect
      .poll(() =>
        app.evaluate(async ({ BrowserWindow }) => {
          const window = BrowserWindow.getAllWindows().find(
            (item) => item.getTitle() === "Gesture gate fixture",
          );
          if (!window) throw new Error("The gesture fixture window did not open");
          return window.webContents.mainFrame.executeJavaScript(
            "window.testPanelFocusResults",
            false,
          );
        }),
      )
      .toEqual([
        { name: "gesture-a", accepted: false },
        { name: "gesture-b", accepted: true },
      ]);
    await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(
        (item) => item.getTitle() === "Gesture gate fixture",
      );
      if (!window) throw new Error("The gesture fixture window did not open");
      await window.webContents.mainFrame.executeJavaScript("window.testGestureResults = []", false);
    });
    await page.mouse.click(40, 40);
    await expect.poll(results).toEqual([{ name: "gesture-a", accepted: true }]);
    await page.keyboard.press("Enter");
    await expect.poll(results).toEqual([
      { name: "gesture-a", accepted: true },
      { name: "gesture-a", accepted: true },
    ]);
    await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(
        (item) => item.getTitle() === "Gesture gate fixture",
      );
      if (!window) throw new Error("The app window did not open");
      const main = window.webContents.mainFrame;
      const a = main.framesInSubtree.find((frame) => frame.name === "gesture-a");
      if (!a) throw new Error("The first frame did not load");
      await a.executeJavaScript("parent.postMessage('test-attachment-open', '*')", false);
    });
    await expect.poll(results).toEqual([
      { name: "gesture-a", accepted: true },
      { name: "gesture-a", accepted: true },
      { name: "gesture-a", accepted: false },
    ]);
    await page.mouse.click(40, 190);
    await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(
        (item) => item.getTitle() === "Gesture gate fixture",
      );
      if (!window) throw new Error("The app window did not open");
      const main = window.webContents.mainFrame;
      const a = main.framesInSubtree.find((frame) => frame.name === "gesture-a");
      if (!a) throw new Error("The first frame did not load");
      await a.executeJavaScript("parent.postMessage('test-attachment-open', '*')", false);
    });
    await expect.poll(results).toEqual([
      { name: "gesture-a", accepted: true },
      { name: "gesture-a", accepted: true },
      { name: "gesture-a", accepted: false },
      { name: "gesture-a", accepted: false },
    ]);
    await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(
        (item) => item.getTitle() === "Gesture gate fixture",
      );
      if (!window) throw new Error("The gesture fixture window did not open");
      const b = window.webContents.mainFrame.framesInSubtree.find(
        (frame) => frame.name === "gesture-b",
      );
      if (!b) throw new Error("The second frame did not load");
      await b.executeJavaScript("parent.postMessage('test-attachment-open', '*')", false);
    });
    await expect.poll(results).toEqual([
      { name: "gesture-a", accepted: true },
      { name: "gesture-a", accepted: true },
      { name: "gesture-a", accepted: false },
      { name: "gesture-a", accepted: false },
      { name: "gesture-b", accepted: true },
    ]);
    await page.mouse.click(40, 190);
    await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(
        (item) => item.getTitle() === "Gesture gate fixture",
      );
      if (!window) throw new Error("The gesture fixture window did not open");
      const main = window.webContents.mainFrame;
      await main.executeJavaScript(
        "window.testGestureGate.focusFrame(document.querySelector('[name=gesture-a]'))",
        false,
      );
      const a = main.framesInSubtree.find((frame) => frame.name === "gesture-a");
      if (!a) throw new Error("The first frame did not load");
      await a.executeJavaScript("parent.postMessage('test-attachment-open', '*')", false);
    });
    await expect.poll(results).toEqual([
      { name: "gesture-a", accepted: true },
      { name: "gesture-a", accepted: true },
      { name: "gesture-a", accepted: false },
      { name: "gesture-a", accepted: false },
      { name: "gesture-b", accepted: true },
      { name: "gesture-a", accepted: false },
    ]);
    await page.mouse.click(40, 350);
    await expect
      .poll(() =>
        app.evaluate(async ({ BrowserWindow }) => {
          const window = BrowserWindow.getAllWindows().find(
            (item) => item.getTitle() === "Gesture gate fixture",
          );
          if (!window) throw new Error("The gesture fixture window did not open");
          return window.webContents.mainFrame.executeJavaScript(
            "document.activeElement?.name",
            false,
          );
        }),
      )
      .toBe("gesture-a");
    await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(
        (item) => item.getTitle() === "Gesture gate fixture",
      );
      if (!window) throw new Error("The gesture fixture window did not open");
      const a = window.webContents.mainFrame.framesInSubtree.find(
        (frame) => frame.name === "gesture-a",
      );
      if (!a) throw new Error("The first frame did not load");
      await a.executeJavaScript("parent.postMessage('test-attachment-open', '*')", false);
    });
    await expect.poll(results).toEqual([
      { name: "gesture-a", accepted: true },
      { name: "gesture-a", accepted: true },
      { name: "gesture-a", accepted: false },
      { name: "gesture-a", accepted: false },
      { name: "gesture-b", accepted: true },
      { name: "gesture-a", accepted: false },
      { name: "gesture-a", accepted: false },
    ]);
    await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(
        (item) => item.getTitle() === "Gesture gate fixture",
      );
      if (!window) throw new Error("The gesture fixture window did not open");
      await window.webContents.mainFrame.executeJavaScript(
        "document.querySelector('#gesture-test-overlay > button').focus()",
        false,
      );
    });
    await page.keyboard.press("Tab");
    await expect
      .poll(() =>
        app.evaluate(async ({ BrowserWindow }) => {
          const window = BrowserWindow.getAllWindows().find(
            (item) => item.getTitle() === "Gesture gate fixture",
          );
          if (!window) throw new Error("The gesture fixture window did not open");
          return window.webContents.mainFrame.executeJavaScript(
            "document.activeElement?.name",
            false,
          );
        }),
      )
      .toBe("gesture-a");
    await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(
        (item) => item.getTitle() === "Gesture gate fixture",
      );
      if (!window) throw new Error("The gesture fixture window did not open");
      const a = window.webContents.mainFrame.framesInSubtree.find(
        (frame) => frame.name === "gesture-a",
      );
      if (!a) throw new Error("The first frame did not load");
      await a.executeJavaScript("parent.postMessage('test-attachment-open', '*')", false);
    });
    await expect.poll(results).toEqual([
      { name: "gesture-a", accepted: true },
      { name: "gesture-a", accepted: true },
      { name: "gesture-a", accepted: false },
      { name: "gesture-a", accepted: false },
      { name: "gesture-b", accepted: true },
      { name: "gesture-a", accepted: false },
      { name: "gesture-a", accepted: false },
      { name: "gesture-a", accepted: false },
    ]);
    await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(
        (item) => item.getTitle() === "Gesture gate fixture",
      );
      if (!window) throw new Error("The gesture fixture window did not open");
      const main = window.webContents.mainFrame;
      await main.executeJavaScript("window.testGestureResults = []", false);
      const a = main.framesInSubtree.find((frame) => frame.name === "gesture-a");
      if (!a) throw new Error("The first frame did not load");
      await a.executeJavaScript(
        `let sent = 0; const timer = setInterval(() => { parent.postMessage('test-attachment-open', '*'); if (++sent === 100) clearInterval(timer); }, 5)`,
        false,
      );
    });
    await page.mouse.move(40, 190, { steps: 20 });
    await expect
      .poll(() => frameBState("document.querySelector('button').matches(':hover')"))
      .toBe(true);
    await page.mouse.click(40, 190);
    await expect.poll(async () => (await results()).length).toBe(100);
    expect(await results()).toEqual(
      Array.from({ length: 100 }, () => ({ name: "gesture-a", accepted: false })),
    );
    await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(
        (item) => item.getTitle() === "Gesture gate fixture",
      );
      if (!window) throw new Error("The gesture fixture window did not open");
      const b = window.webContents.mainFrame.framesInSubtree.find(
        (frame) => frame.name === "gesture-b",
      );
      if (!b) throw new Error("The second frame did not load");
      await b.executeJavaScript("parent.postMessage('test-attachment-open', '*')", false);
    });
    await expect
      .poll(async () => (await results()).at(-1))
      .toEqual({ name: "gesture-b", accepted: true });

    await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(
        (item) => item.getTitle() === "Gesture gate fixture",
      );
      if (!window) throw new Error("The gesture fixture window did not open");
      await window.webContents.mainFrame.executeJavaScript("window.testGestureResults = []", false);
    });
    await page.mouse.move(40, 40, { steps: 20 });
    await page.mouse.click(40, 40);
    await expect.poll(results).toEqual([{ name: "gesture-a", accepted: true }]);
    await app.evaluate(({ BrowserWindow }) => {
      const other = new BrowserWindow({ show: true });
      other.focus();
      Reflect.set(globalThis, "gestureFocusOther", other);
    });
    await expect
      .poll(() =>
        app.evaluate(
          ({ BrowserWindow }) =>
            BrowserWindow.getFocusedWindow() === Reflect.get(globalThis, "gestureFocusOther"),
        ),
      )
      .toBe(true);
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(
        (item) => item.getTitle() === "Gesture gate fixture",
      );
      if (!window) throw new Error("The gesture fixture window did not open");
      window.focus();
      const other = Reflect.get(globalThis, "gestureFocusOther") as InstanceType<
        typeof BrowserWindow
      >;
      other.close();
    });
    await expect
      .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow()?.getTitle()))
      .toBe("Gesture gate fixture");
    const activation = await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(
        (item) => item.getTitle() === "Gesture gate fixture",
      );
      if (!window) throw new Error("The gesture fixture window did not open");
      const a = window.webContents.mainFrame.framesInSubtree.find(
        (frame) => frame.name === "gesture-a",
      );
      if (!a) throw new Error("The first frame did not load");
      return a.executeJavaScript(
        "const active = navigator.userActivation.isActive; document.querySelector('button').click(); active",
        false,
      );
    });
    expect(activation).toBe(false);
    await expect.poll(results).toEqual([
      { name: "gesture-a", accepted: true },
      { name: "gesture-a", accepted: false },
    ]);
  } finally {
    await launched.close();
  }
});
