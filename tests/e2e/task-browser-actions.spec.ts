import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import type { CrewmateBrowser, TaskBrowsers } from "../../src/core/browser/taskBrowsers";
import { TASK_BROWSER_PAGE } from "../../src/shared/taskBrowser";
import { scratchDir } from "../helpers/scratchDirs";
import { launchApp } from "./launch";
import { closeSite, pageSays } from "./taskBrowser";

const SITE = `<!doctype html><title>Browser actions</title>
<style>body{font:20px sans-serif;padding:24px}button,input{font:inherit}#menu{display:none}#hover:hover+#menu{display:block}#source,#target{display:inline-block;padding:30px;border:2px solid;margin:20px}#pad{height:1800px}</style>
<h1>Browser actions</h1><button id="hover">Show menu</button><p id="menu">Menu opened</p>
<label>Name <input id="name"></label><label>City <input id="city"></label>
<button id="source">Drag item</button><button id="target">Drop here</button><p id="result">Not dropped</p>
<div id="pad"></div><button id="bottom">End of page</button>
<script>let down=false;source.onpointerdown=e=>{down=e.isTrusted};target.onpointerup=e=>{if(down&&e.isTrusted)result.textContent='Dropped with real input';down=false};if(location.search==='?native'){source.draggable=true;target.ondragover=e=>e.preventDefault();target.ondrop=e=>{e.preventDefault();if(e.isTrusted)result.textContent='Dropped with native drag'};}</script>`;

/**
 * A message box that lists people after @, as a chat page does (issue #2335):
 * the list follows real key presses, never text put in. The draft selects
 * all it holds when it gets the focus, and the note moves the focus to Pay
 * once it holds three characters.
 */
const MESSAGE = `<!doctype html><meta charset="utf-8"><title>Team chat</title>
<style>body{font:20px sans-serif;padding:24px}input,button{font:inherit}label{display:block;margin:12px 0}#message{border:2px solid #888;padding:10px;min-height:28px;white-space:pre-wrap}#people{border:1px solid #888;margin:4px 0;padding:0;list-style:none;width:320px}#people:empty{display:none}#people li{padding:6px 10px}#people [aria-selected=true]{background:#cfe3ff}#message span{background:#cfe3ff;border-radius:4px}</style>
<h1>Write to the team</h1><form id="form"><div id="message" contenteditable="true" role="textbox" aria-label="Message"></div><ul id="people" role="listbox" aria-label="People"></ul>
<label>Draft <input id="draft" value="Kept draft"></label><label>Password <input id="password" type="password"></label><label>Note <input id="note"></label>
<button id="pay">Pay</button></form><p id="paid">0 paid</p><p id="keys">0 down, 0 up</p>
<script>
const names = ['Amara Ekhator', 'Amina Rao', 'Ben Okafor'];
let query = null, at = 0, down = 0, up = 0, paid = 0;
const found = () => query === null ? [] : names.filter((name) => name.toLowerCase().startsWith(query));
const draw = () => { people.innerHTML = found().map((name, place) => '<li role="option" aria-selected="' + (place === at) + '">' + name + '</li>').join(''); };
const typed = (e) => e.isTrusted && [...e.key].length === 1;
message.addEventListener('keydown', (e) => {
  if (typed(e)) {
    down += 1;
    if (e.key === '@') query = ''; else if (query !== null) query += e.key.toLowerCase();
    at = 0;
  } else if (found().length && e.key === 'ArrowDown') { e.preventDefault(); at = (at + 1) % found().length; }
  else if (found().length && e.key === 'Enter') {
    e.preventDefault();
    const text = getSelection().anchorNode;
    const chip = document.createElement('span');
    chip.contentEditable = 'false';
    chip.textContent = '@' + found()[at];
    text.data = text.data.slice(0, -(query.length + 1));
    message.append(chip, ' ');
    getSelection().selectAllChildren(message);
    getSelection().collapseToEnd();
    query = null;
  }
  draw();
});
message.addEventListener('keyup', (e) => { if (typed(e)) up += 1; keys.textContent = down + ' down, ' + up + ' up'; });
draft.addEventListener('focus', () => draft.select());
note.addEventListener('input', () => { if (note.value.length === 3) pay.focus(); });
form.addEventListener('submit', (e) => { e.preventDefault(); paid += 1; document.getElementById('paid').textContent = paid + ' paid'; });
</script>`;

// This journey exercises the real core delegate and Electron host inside the
// hermetic launcher, not a stand-in. The small bundle is test-only and gives
// the test no new production IPC or model tool.
test("guarded browser actions use real input and photograph one element", async ({
  browserName,
}, info) => {
  void browserName;
  test.setTimeout(120_000);
  const dir = scratchDir("infinitary-browser-actions-");
  const require = createRequire(import.meta.url);
  const fromVite = createRequire(require.resolve("vite"));
  const { build } = fromVite("esbuild") as { build: (options: unknown) => Promise<unknown> };
  const bundle = join(dir, "probe.cjs");
  await build({
    stdin: {
      contents: `export { TaskBrowsers } from './src/core/browser/taskBrowsers'; export { createTaskBrowserHost } from './src/main/host/taskBrowser';`,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron"],
    tsconfig: "tsconfig.node.json",
    outfile: bundle,
  });
  const server = createServer((req, res) => res.end(req.url === "/message" ? MESSAGE : SITE));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no site address");
  const url = `http://127.0.0.1:${address.port}/`;
  const launched = await launchApp();
  const transcript: string[] = [];
  const evidence = process.env.FM_ACTION_EVIDENCE ?? info.outputPath("pictures");
  try {
    await launched.app.evaluate(
      async ({ app }, input) => {
        const { createRequire } = process.getBuiltinModule("node:module");
        const require = createRequire(`${app.getAppPath()}/package.json`);
        const { TaskBrowsers, createTaskBrowserHost } = require(input.bundle);
        (globalThis as typeof globalThis & { __actionProbe: TaskBrowsers }).__actionProbe =
          new TaskBrowsers({
            host: createTaskBrowserHost(),
            evidenceDir: () => input.evidence,
          });
      },
      { bundle, evidence: resolve(evidence) },
    );
    const call = async (method: keyof CrewmateBrowser, input: unknown = {}) => {
      const result = await launched.app.evaluate(
        async (_electron, args) => {
          const probe = (globalThis as typeof globalThis & { __actionProbe: TaskBrowsers })
            .__actionProbe;
          const driver = probe.forTask("actions");
          const invoke = driver[args.method] as (input: unknown) => Promise<{ text: string }>;
          return invoke(args.input);
        },
        { method, input },
      );
      transcript.push(`${method} ${JSON.stringify(input)}\n${result.text}`);
      return result as { text: string };
    };
    let outline = (await call("navigate", { url })).text;
    const ref = (name: string) => {
      const found = outline
        .split("\n")
        .find((line) => line.includes(`"${name}"`))
        ?.match(/\[(g\d+:e\d+)\]/)?.[1];
      if (!found) throw new Error(`No ref for ${name}: ${outline}`);
      return found;
    };
    await call("capture", { name: "actions-initial" });
    await call("act", { action: "hover", ref: ref("Show menu") });
    expect(await pageSays(launched.app, url, "menu")).toBe("Menu opened");
    outline = (await call("inspect")).text;
    expect(outline).toContain("Menu opened");
    await call("capture", { name: "hover-after" });
    await call("act", {
      action: "fill",
      fields: [
        { ref: ref("Name"), text: "Ada" },
        { ref: ref("City"), text: "Paris" },
      ],
    });
    expect(await pageSays(launched.app, url, "name", "value")).toBe("Ada");
    expect(await pageSays(launched.app, url, "city", "value")).toBe("Paris");
    await call("act", { action: "drag", ref: ref("Drag item"), to: ref("Drop here") });
    expect(await pageSays(launched.app, url, "result")).toBe("Dropped with real input");
    await call("capture", { name: "actions-after" });
    const picture = await call("capture", { name: "element-after", ref: ref("Drop here") });
    expect(picture.text).toContain("Saved");
    const png = readFileSync(join(evidence, "element-after.png"));
    // PNG dimensions demonstrate a crop, not the page-sized photograph.
    expect(png.readUInt32BE(16)).toBeGreaterThan(0);
    expect(png.readUInt32BE(16)).toBeLessThan(TASK_BROWSER_PAGE.width);
    const bottom = (await call("act", { action: "scroll", direction: "bottom" })).text;
    expect(bottom).toContain("End of page");
    expect(bottom).not.toContain('button "Show menu"');
    await call("capture", { name: "bottom-after" });
    const top = (await call("act", { action: "scroll", direction: "top" })).text;
    expect(top).toContain('button "Show menu"');
    expect(top).not.toContain('button "End of page"');
    await call("capture", { name: "top-after" });
    outline = (await call("navigate", { url: `${url}?native` })).text;
    await call("act", { action: "drag", ref: ref("Drag item"), to: ref("Drop here") });
    expect(await pageSays(launched.app, url, "result")).toBe("Dropped with native drag");
    const stale = ref("Name");
    outline = (await call("navigate", { url: `${url}?new-page` })).text;
    expect(
      (
        await call("act", {
          action: "fill",
          fields: [
            { ref: ref("City"), text: "Changed" },
            { ref: stale, text: "wrong" },
          ],
        })
      ).text,
    ).toContain("ref");
    expect(await pageSays(launched.app, url, "city", "value")).toBe("");

    const says = (id: string, read?: "value") => pageSays(launched.app, `${url}message`, id, read);
    outline = (await call("navigate", { url: `${url}message` })).text;
    // Text put in opens no list: only the keys do.
    outline = (await call("act", { action: "set", ref: ref("Message"), text: "@Am" })).text;
    expect(await says("people")).toBe("");
    outline = (await call("act", { action: "set", ref: ref("Message"), text: "" })).text;
    // An answer names only the lines that changed, so each field's ref comes from a fresh look.
    const typeAt = async (name: string, text: string) => {
      outline = (await call("inspect")).text;
      const input = { action: "type", ref: ref(name), text, at: "cursor" };
      outline = (await call("act", input)).text;
    };
    await typeAt("Message", "Hi @Am");
    expect(outline).toContain("Amara Ekhator, Amina Rao");
    await call("capture", { name: "mention-list" });
    await call("act", { action: "press", key: "ArrowDown" });
    await call("act", { action: "press", key: "Enter" });
    await typeAt("Message", "and José, please look 🎉");
    expect(await says("message")).toBe("Hi @Amina Rao and José, please look 🎉");
    expect(await says("keys")).toBe("29 down, 29 up");
    await call("capture", { name: "mention-message" });

    // What a field holds stays, though the page selected all of it.
    await typeAt("Draft", "!");
    expect(await says("draft", "value")).toBe("Kept draft!");
    outline = (await call("act", { action: "press", key: "Home", ref: ref("Draft") })).text;
    await typeAt("Draft", "My ");
    expect(await says("draft", "value")).toBe("My Kept draft!");

    await typeAt("Password", "secret");
    expect(outline).toContain("is a password field, so nothing was typed");
    expect(await says("password", "value")).toBe("");

    // A space on Pay would press it, and a line break in a field would send its form.
    await typeAt("Note", "a line\nbreak");
    expect(outline).toContain("Nothing was typed");
    await typeAt("Note", "a b c d");
    expect(outline).toContain("Stopped after 3 of 7 characters");
    expect(await says("note", "value")).toBe("a b");
    expect(await says("paid")).toBe("0 paid");
    await call("close");
  } finally {
    writeFileSync(info.outputPath("actions-transcript.txt"), transcript.join("\n\n"));
    if (process.env.FM_ACTION_EVIDENCE)
      writeFileSync(join(evidence, "after-transcript.txt"), transcript.join("\n\n"));
    await launched.app.evaluate(() =>
      (globalThis as typeof globalThis & { __actionProbe: TaskBrowsers }).__actionProbe.closeAll(),
    );
    await launched.close();
    await closeSite(server);
  }
});
