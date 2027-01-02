import { expect, test } from "vitest";
import { commands } from "vitest/browser";

/**
 * A merge card's line count opens its change on a phone (docs/ios.md, "A change's lines"). The phone's own card page
 * (`cardHost.ts`) draws the fact the computer marked as a button where native code has the reader, and tells native code
 * of a person's press alone, naming no card: native code opens its own card's change. Without the reader or the mark,
 * the count stays the plain text it was. The page runs as the phone's web view holds it, beside a stand-in for the
 * phone's native code.
 */

const facts = (mark: string) =>
  `<div class="inf-facts" data-facts><span data-fact="lines"${mark} title="+12 added −3 deleted"><span class="inf-foot-v">+12 −3</span></span></div>`;

/** The phone's answer to the page's ask for its scripts' hashes, as CardBody.kt and CardWebView.swift give it. */
async function scriptHash(script: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(script));
  return `sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}`;
}

/** Each count drawn in the card's frame: whether it is a button, and its words. */
const counts = () =>
  commands.evaluateInFrame(
    { title: "Card body" },
    (() =>
      [...document.querySelectorAll('[data-fact="lines"]')].map((fact) => {
        const button = fact.querySelector("button");
        return [button ? button.getAttribute("aria-label") : "plain", fact.textContent];
      })).toString(),
  );

test("the phone's card page opens its change from the count on a press alone, and keeps a plain count plain", async () => {
  const told: { type: string; [field: string]: unknown }[] = [];
  window.webkit = {
    messageHandlers: {
      cardHost: {
        postMessage: async (message) => {
          const ask = message as { type: string; scripts?: string[] };
          told.push(ask);
          if (ask.type === "hash") return Promise.all((ask.scripts ?? []).map(scriptHash));
          return ask.type === "press" ? false : null;
        },
      },
    },
  };
  await import("../../ios/Infinitary/CardRuntime/cardHost");
  const changes = () => told.filter(({ type }) => type === "change");
  const mount = (body: string, opensChange: boolean) =>
    window.phoneCard.mount({
      body,
      theme: "dark",
      fill: [],
      readOnly: true,
      actions: [],
      width: "wide",
      privateSites: [],
      opensChange,
    });
  const opens = [[expect.stringContaining("+12 added −3 deleted"), "+12 −3"]];

  // The body's own script asks for another card's change, with no press, as the bridge asks for its own.
  const forged = `<script>addEventListener("message", function (event) {
    if (event.data.type !== "initialize") return;
    parent.postMessage({ fm: 2, type: "request", document: event.data.document, id: 7001, verb: "action", action: "inf-read-change", value: { cardId: "another-card", version: 1 } }, "*");
  });</script>`;
  let asked = 0;
  window.addEventListener("message", ({ data }) => {
    if (data?.type === "request" && data.id === 7001) asked += 1;
  });
  void mount(`<p>Ready.</p>${forged}${facts(' data-inf-change=""')}`, true);
  await expect.poll(counts).toEqual(opens);
  await expect.poll(() => asked).toBe(1);
  // The page settles whether a person pressed in promises alone, so one turn of its loop later it has told all it will.
  await new Promise((resolve) => setTimeout(resolve));
  expect(changes()).toEqual([]);

  await commands.clickInFrame("Card body", '[data-fact="lines"] button', { x: 0.5, y: 0.5 });
  await expect.poll(changes).toEqual([{ type: "change" }]);

  // An older computer marks nothing, and a place with no reader makes no button.
  void mount(`<p>Older.</p>${facts("")}`, true);
  await expect.poll(counts).toEqual([["plain", "+12 −3"]]);
  void mount(`<p>No reader.</p>${facts(' data-inf-change=""')}`, false);
  await expect.poll(counts).toEqual([["plain", "+12 −3"]]);
});
