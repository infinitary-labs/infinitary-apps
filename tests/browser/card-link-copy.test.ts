import { FRAME_BRIDGE_VERSION } from "@shared/plugins/bridge";
import { frameCsp } from "@shared/plugins/containment";
import { buildFrameDocument } from "@shared/plugins/frameDocument";
import { expect, test } from "vitest";
import { commands, userEvent } from "vitest/browser";
import { cardStylesheet } from "../../src/renderer/src/cards/prototypeSrcdoc";

/**
 * The copy key on a focused link in a card (#3735, and the maintainers' review
 * of its pull request, #3917): it copies the address the card wrote, never one
 * the page resolves from it, and leaves a copy the card's own handler took.
 * The body goes through the real bridge and frame document in a sandboxed
 * frame, whose relative links resolve against this page's own http address.
 */

const FRAME = "link-copy";

const BODY = `
  <p id="plain">The venue's pages.</p>
  <p><a id="written" href="https://example.com/venue">Venue</a></p>
  <p><a id="inside" href="#plain">Back to the top</a></p>
  <p><a id="broken" href="https://[broken">Broken</a></p>
  <svg width="120" height="30"><a id="drawn" href="https://example.com/plan"><text y="20">Plan</text></a></svg>
  <p id="own"><a id="quoted" href="https://example.com/quote">Quote</a></p>`;

const OWN = "The quote, as the card words it";

const SCRIPT = `document.getElementById("own").addEventListener("copy", function (event) {
  event.clipboardData.setData("text/plain", ${JSON.stringify(OWN)});
  event.preventDefault();
});`;

async function scriptHash(script: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(script));
  return `sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}`;
}

async function mount(): Promise<void> {
  const frame = document.createElement("iframe");
  frame.name = FRAME;
  frame.title = FRAME;
  frame.setAttribute("sandbox", "allow-scripts");
  frame.style.cssText = "width:600px;height:420px;border:0";
  const ready = new Promise<void>((resolve) => {
    addEventListener("message", (event) => {
      if (event.source !== frame.contentWindow) return;
      const data = event.data as { type: string; document?: unknown };
      if (data.type !== "ready") return;
      frame.contentWindow?.postMessage(
        { fm: FRAME_BRIDGE_VERSION, type: "initialize", document: data.document },
        "*",
      );
      resolve();
    });
  });
  frame.srcdoc = buildFrameDocument({
    csp: frameCsp([await scriptHash(SCRIPT)]),
    theme: "dark",
    style: cardStylesheet(),
    html: BODY,
    script: SCRIPT,
  });
  document.body.replaceChildren(frame);
  await ready;
}

const modifier = navigator.platform.includes("Mac") ? "Meta" : "Control";

/** Focus the link in the card and press the copy key on it. */
async function copyKeyOn(id: string): Promise<void> {
  // A press in the frame first: script focus alone leaves the keys with this page.
  await commands.clickInFrame(FRAME, "#plain", { x: 0.9, y: 0.5 });
  await commands.evaluateInFrame(FRAME, "((id) => document.getElementById(id).focus())", id);
  await userEvent.keyboard(`{${modifier}>}c{/${modifier}}`);
}

/** What the clipboard holds, read back by pasting into a field of the test's own. */
async function clipboard(): Promise<string> {
  const sink = document.createElement("textarea");
  document.body.append(sink);
  sink.focus();
  await userEvent.keyboard(`{${modifier}>}v{/${modifier}}`);
  const pasted = sink.value;
  sink.remove();
  return pasted;
}

test("the copy key copies a link's written address, from a drawing too", async () => {
  await mount();
  await copyKeyOn("written");
  expect(await clipboard()).toBe("https://example.com/venue");
  await copyKeyOn("drawn");
  expect(await clipboard()).toBe("https://example.com/plan");
});

test("a link into the card's own page, or one that is no address, copies nothing", async () => {
  await mount();
  await copyKeyOn("written");
  for (const id of ["inside", "broken"]) {
    await copyKeyOn(id);
    expect(await clipboard(), id).toBe("https://example.com/venue");
  }
});

test("a card's own copy handler keeps its answer", async () => {
  await mount();
  await copyKeyOn("quoted");
  expect(await clipboard()).toBe(OWN);
});
