import { FRAME_BRIDGE_VERSION } from "@shared/plugins/bridge";
import { frameCsp } from "@shared/plugins/containment";
import { buildFrameDocument } from "@shared/plugins/frameDocument";
import { expect, test } from "vitest";
import { commands } from "vitest/browser";

/**
 * A local path a card body writes is a link whose press asks the host to
 * show it in its folder (the ask: "can we make it so infinitary allows me to
 * click the dir?", about an evidence folder a card named in mono). The body
 * goes through the real bridge script and frame document in a sandboxed
 * frame, and the test plays the host as a card's mount does: it answers
 * `ready` with `keys` saying `addresses`, `tasks` naming a recorded task and
 * `paths` naming the paths that exist, and records what the frame posts.
 */

const EVIDENCE = "/Users/sam/Library/Application Support/infinitary/crewmates/0a725227/evidence";
const REPORT = `${EVIDENCE}/report.pdf`;
const MISSING = "/Users/sam/Library/Application Support/infinitary/gone";

const BODY = `
  <p id="folder">Pictures are in <code class="inf-mono">${EVIDENCE}</code>.</p>
  <p id="report">Read ${REPORT}, then INF-12.</p>
  <p id="shorter">${EVIDENCE}-old stays words, as does ${MISSING}.</p>
  <p id="address">See https://example.com${EVIDENCE} for the upload.</p>
  <p><button type="button">${EVIDENCE}</button></p>`;

type Heard = { type: string; path?: string; href?: string };

async function mount(name: string, paths: readonly string[]): Promise<Heard[]> {
  const frameDocument = buildFrameDocument({
    csp: frameCsp([]),
    theme: "dark",
    style: "body{font:14px sans-serif;color:#ddd;background:#111}",
    html: BODY,
  });
  const frame = document.createElement("iframe");
  frame.name = name;
  frame.setAttribute("sandbox", "allow-scripts");
  frame.style.cssText = "width:600px;height:400px;border:0";
  const heard: Heard[] = [];
  addEventListener("message", (event) => {
    if (event.source !== frame.contentWindow) return;
    const data = event.data as Heard & { document?: unknown };
    heard.push(data);
    if (data.type !== "ready") return;
    const post = (message: Record<string, unknown>) =>
      frame.contentWindow?.postMessage({ fm: FRAME_BRIDGE_VERSION, ...message }, "*");
    post({ type: "keys", pictures: true, escape: false, addresses: true });
    post({ type: "tasks", keys: ["INF-12"] });
    post({ type: "paths", paths });
    post({ type: "initialize", document: data.document });
  });
  frame.srcdoc = frameDocument;
  document.body.replaceChildren(frame);
  return heard;
}

function inFrame<T>(name: string, read: () => T): Promise<T> {
  return commands.evaluateInFrame(name, read.toString()) as Promise<T>;
}

function linkedPaths(name: string) {
  return inFrame(name, () =>
    [...document.querySelectorAll("a[data-inf-path]")].map((link) => ({
      path: link.getAttribute("data-inf-path"),
      words: link.textContent,
      tab: link.getAttribute("tabindex"),
    })),
  );
}

test("a path the host says exists links where the words write it, and its press posts the path", async () => {
  const heard = await mount("paths-card", [EVIDENCE, REPORT]);
  await expect
    .poll(() => linkedPaths("paths-card"))
    .toEqual([
      { path: EVIDENCE, words: EVIDENCE, tab: "0" },
      { path: REPORT, words: REPORT, tab: "0" },
    ]);
  const around = await inFrame("paths-card", () => ({
    folder: document.getElementById("folder")?.textContent,
    report: document.getElementById("report")?.textContent,
    key: document.querySelector("#report [data-inf-key]")?.textContent,
    address: document.querySelector("#address a[data-inf-address]")?.getAttribute("href"),
  }));
  expect(around).toEqual({
    folder: `Pictures are in ${EVIDENCE}.`,
    report: `Read ${REPORT}, then INF-12.`,
    key: "INF-12",
    address: "https://example.com/Users/sam/Library/Application",
  });

  await inFrame("paths-card", () =>
    document.querySelector<HTMLElement>("#folder a[data-inf-path]")?.click(),
  );
  await inFrame("paths-card", () => {
    const link = document.querySelector<HTMLElement>("#report a[data-inf-path]");
    link?.focus();
    link?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await inFrame("paths-card", () => new Promise((done) => requestAnimationFrame(done)));
  expect(heard.filter((message) => message.type === "path").map((message) => message.path)).toEqual(
    [EVIDENCE, REPORT],
  );
});

test("a mount the host names no paths for leaves every path as words", async () => {
  await mount("paths-none", []);
  await expect
    .poll(() => inFrame("paths-none", () => document.querySelector("[data-inf-key]") !== null))
    .toBe(true);
  expect(await linkedPaths("paths-none")).toEqual([]);
});
