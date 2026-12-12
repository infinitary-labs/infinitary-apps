import { createRequire } from "node:module";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { launchApp } from "./launch";

const require = createRequire(import.meta.url);
const bundled = createRequire(require.resolve("electron-vite"));
const esbuild: {
  build: (options: object) => Promise<{ outputFiles: { text: string }[] }>;
} = bundled("esbuild");

// The captain asked that a native action require one genuine press in its own frame.
test("a frame cannot reuse a press or spend another frame's press", async () => {
  const gate = await esbuild.build({
    stdin: {
      contents: `import { guardFrameActivation } from './src/renderer/src/plugins/frames/frameActivation';
import { takeFrameGesture } from './src/renderer/src/plugins/frames/frameFocus';
window.testGestureGate = { guardFrameActivation, takeFrameGesture };`,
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
  const launched = await launchApp({ withMockProvider: true });
  try {
    const { app, page } = launched;
    await app.evaluate(async ({ BrowserWindow }, source) => {
      const window = BrowserWindow.getAllWindows()[0];
      if (!window) throw new Error("The app window did not open");
      const frame = window.webContents.mainFrame;
      await frame.executeJavaScript(source, false);
      await frame.executeJavaScript(
        // biome-ignore lint/plugin/e2e-frame-door: The test creates the frames whose gesture boundary it checks.
        `
        window.testGestureResults = [];
        window.testGestureMessages = [];
        window.testGestureGate.guardFrameActivation();
        const overlay = document.createElement('div');
        overlay.id = 'gesture-test-overlay';
        overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:white;-webkit-app-region:no-drag';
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
          if (event.data !== 'test-attachment-open') return;
          const child = [...overlay.querySelectorAll('iframe')].find(frame => frame.contentWindow === event.source);
          window.testGestureMessages.push(child?.name ?? 'unknown');
          if (!child) return;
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
          const window = BrowserWindow.getAllWindows()[0];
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
      const window = BrowserWindow.getAllWindows()[0];
      if (!window) throw new Error("The app window did not open");
      const main = window.webContents.mainFrame;
      const a = main.framesInSubtree.find((frame) => frame.name === "gesture-a");
      if (!a) throw new Error("The first frame did not load");
      await a.executeJavaScript(
        `window.testClicks = 0; document.querySelector('button').addEventListener('click', () => { window.testClicks++; parent.postMessage('test-attachment-open', '*'); })`,
        false,
      );
    });
    const results = () =>
      app.evaluate(async ({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows()[0];
        if (!window) throw new Error("The app window did not open");
        const main = window.webContents.mainFrame;
        const result = await main.executeJavaScript("window.testGestureResults", false);
        if (Array.isArray(result) && result.length) return result;
        const frame = main.framesInSubtree.find((item) => item.name === "gesture-a");
        return {
          result,
          messages: await main.executeJavaScript("window.testGestureMessages", false),
          clicks: frame && (await frame.executeJavaScript("window.testClicks", false)),
        };
      });
    await page.mouse.click(40, 40);
    await expect.poll(results).toEqual([{ name: "gesture-a", accepted: true }]);
    await page.keyboard.press("Enter");
    await expect.poll(results).toEqual([
      { name: "gesture-a", accepted: true },
      { name: "gesture-a", accepted: true },
    ]);
    await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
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
      const window = BrowserWindow.getAllWindows()[0];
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
  } finally {
    await launched.close();
  }
});
