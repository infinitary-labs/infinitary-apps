import { expect, test } from "@playwright/test";
import { notchOverlayPage } from "../../src/main/notchOverlayPage";
import { scratchDir } from "../helpers/scratchDirs";
import { launchApp } from "./launch";

/**
 * The captain's ask: from the notch, see how many decisions and notes wait.
 * The overlay's page is drawn in a hidden window of the real app (its place
 * at a notch needs a notched display and is read from `notchOverlayBounds`'
 * own test), so the counts, the dimmed zero side and the hidden empty state
 * are read from the page itself, and its picture is taken without any macOS
 * screen permission.
 */
test("the notch page shows decisions left, notes right, dims a zero and hides when empty", async () => {
  const { app, close } = await launchApp({
    userDataDir: scratchDir("infinitary-notch-page-"),
    withMockProvider: true,
  });
  try {
    const read = (decisions: number, notes: number) =>
      app.evaluate(
        async ({ BrowserWindow }, { html, decisions, notes }) => {
          const win = new BrowserWindow({
            show: false,
            frame: false,
            width: 328,
            height: 38,
            transparent: true,
          });
          await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
          await win.webContents.executeJavaScript(`window.setCounts(${decisions},${notes})`);
          const facts = await win.webContents.executeJavaScript(`({
            decisions: document.querySelector("#d b").textContent,
            notes: document.querySelector("#n b").textContent,
            shown: document.querySelector("#d").classList.contains("on") && document.querySelector("#n").classList.contains("on"),
            dimmed: [...document.querySelectorAll(".zero")].map((e) => e.id),
          })`);
          // The wings slide in over a third of a second; the picture waits for them to rest.
          await win.webContents.executeJavaScript("new Promise((r) => setTimeout(r, 700))");
          const png = (await win.webContents.capturePage()).toPNG().toString("base64");
          win.destroy();
          return { facts, png };
        },
        { html: notchOverlayPage(), decisions, notes },
      );

    const both = await read(3, 2);
    expect(both.facts).toEqual({ decisions: "3", notes: "2", shown: true, dimmed: [] });
    await test
      .info()
      .attach("notch", { body: Buffer.from(both.png, "base64"), contentType: "image/png" });

    const onlyNotes = await read(0, 2);
    expect(onlyNotes.facts).toEqual({ decisions: "0", notes: "2", shown: true, dimmed: ["d"] });

    const none = await read(0, 0);
    expect(none.facts.shown).toBe(false);
  } finally {
    await close();
  }
});
