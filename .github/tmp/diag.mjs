import { readFileSync, writeFileSync } from "node:fs";
const edit = (file, pairs) => {
  let text = readFileSync(file, "utf8");
  for (const [from, to] of pairs) {
    if (!text.includes(from)) throw new Error(`${file}: no ${from}`);
    text = text.replace(from, () => to);
  }
  writeFileSync(file, text);
};
edit("src/renderer/src/plugins/panelActions.ts", [
  [
    "const gate = draft ? never : () => frameHoldsFocus(frame);",
    `const gate = draft ? never : async () => { const held = await frameHoldsFocus(frame); console.log("DIAG gate", id, held, document.activeElement?.tagName, (document.activeElement as HTMLIFrameElement | null)?.name, frame()?.name, document.hasFocus()); return held; };`,
  ],
  ["const frame = made?.frame ?? (() => null);", `const frame = made?.frame ?? (() => null); if (id.startsWith("point.")) console.log("DIAG action", id, JSON.stringify(value)?.slice(0, 90));`],
]);
edit("src/renderer/src/app/stackActions.ts", [
  [
    "bringBackCards: (cardIds) => bringCardsBack(get, set, cardIds),",
    `bringBackCards: (cardIds) => bringCardsBack(get, set, cardIds).then((back) => { console.log("DIAG back", back, JSON.stringify(get().cards.map((c) => [c.id, c.minimized ?? false]))); return back; }),`,
  ],
]);
edit("src/renderer/src/plugins/point/openTask.ts", [
  ["export type OpenTaskValue = ", `for (const kind of ["focus", "blur", "keydown"]) window.addEventListener(kind, (e) => { if (e.target === window || kind === "keydown") console.log("DIAG window", kind, (e as KeyboardEvent).key ?? "", document.activeElement?.tagName, document.hasFocus()); }, true);\nnew MutationObserver((list) => { for (const r of list) for (const n of r.addedNodes) if (n instanceof HTMLElement) for (const f of n.matches("iframe") ? [n] : n.querySelectorAll("iframe")) console.log("DIAG iframe added", (f as HTMLIFrameElement).name, document.activeElement?.tagName); }).observe(document, { childList: true, subtree: true });\nexport type OpenTaskValue = `],
  ["\n  openTaskOn(\n", `\n  console.log("DIAG open", waitingCardId, JSON.stringify(useShellStore.getState().cards.map((c) => [c.id, c.minimized ?? false])));\n  openTaskOn(\n`],
]);
edit("src/panels/now/panel.tsx", [
  [
    "const openTask = useCallback((taskId: string) => void point.openTask(taskId), [point]);",
    `const openTask = useCallback((taskId: string) => { console.log("DIAG click", taskId); void point.openTask(taskId).then((r) => console.log("DIAG answered", r), (e) => console.log("DIAG refused", String(e))); }, [point]);
  useEffect(() => { const say = (e: Event) => console.log("DIAG frame", e.type, (e as KeyboardEvent).key ?? "", e.target instanceof Element ? e.target.getAttribute("data-now-key") : "window", document.activeElement?.getAttribute("data-now-key") ?? document.activeElement?.tagName, document.hasFocus()); const kinds = ["keydown", "keyup", "focusin", "focusout"]; for (const k of kinds) document.addEventListener(k, say, true); window.addEventListener("blur", say); window.addEventListener("focus", say); return () => { for (const k of kinds) document.removeEventListener(k, say, true); window.removeEventListener("blur", say); window.removeEventListener("focus", say); }; }, []);`,
  ],
]);
edit("tests/e2e/card-minimize.spec.ts", [
  ["const { page, app } = demo.launched;", `const { page, app } = demo.launched;
  const diag: string[] = [];
  page.on("console", (m) => { if (m.text().startsWith("DIAG")) diag.push(\`\${Date.now()} \${m.text()}\`); });`],
  [`await pressKey(nowFrame(page).locator(\`[data-now-key="\${key}"]\`), "Enter");
    await expect(shownCard(page, TITLE)).toBeVisible();`, `diag.push(\`\${Date.now()} TEST row press begins\`);
    await pressKey(nowFrame(page).locator(\`[data-now-key="\${key}"]\`), "Enter");
    diag.push(\`\${Date.now()} TEST row press done\`);
    await expect(shownCard(page, TITLE)).toBeVisible().catch(async (error) => {
      const state = await page.evaluate(async () => ({ layer: document.querySelector("[data-card-layer]")?.outerHTML.slice(0, 900) ?? "none", cards: (await window.infinitary.cards.list()).map((c) => [c.id, c.minimized ?? false]), active: document.activeElement?.tagName, focus: document.hasFocus() }));
      console.log("LOST PRESS\\n" + diag.slice(-70).join("\\n") + "\\n" + JSON.stringify(state, null, 1));
      throw error;
    });
    if (process.env.DIAG_KEEP && Math.random() < 0.04) console.log("KEPT PRESS\\n" + diag.slice(-40).join("\\n"));`],
]);
