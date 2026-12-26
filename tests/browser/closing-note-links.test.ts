import { FRAME_BRIDGE_VERSION } from "@shared/plugins/bridge";
import { frameCsp } from "@shared/plugins/containment";
import { buildFrameDocument } from "@shared/plugins/frameDocument";
import { expect, test } from "vitest";
import { commands } from "vitest/browser";
import { closingNoteFrameCases } from "../helpers/closingNoteFrameFixture";

// The approved closing-note plan keeps ordinary navigation while rejected reference destinations stay plain.
test("closing notes preserve task, knowledge and ordinary address links around rejected references", async () => {
  const {
    unsafe,
    ordinary,
    rejectedKey,
    partialAddress,
    prefixedAddress,
    partialEntry,
    partialKey,
    linkedAddress,
    composedRejected,
    composedAuthored,
  } = closingNoteFrameCases;
  const html = `<div id="unsafe">${unsafe.body}</div><div id="ordinary">${ordinary.body}</div><div id="rejected-key">${rejectedKey.body}</div><div id="partial-address">${partialAddress.body}</div><div id="prefixed-address">${prefixedAddress.body}</div><div id="partial-entry">${partialEntry.body}</div><div id="partial-key">${partialKey.body}</div><div id="linked-address">${linkedAddress.body}</div><div id="composed-rejected">${composedRejected.body}</div><div id="composed-authored">${composedAuthored.body}</div>`;
  const frame = document.createElement("iframe");
  frame.name = "closing-note";
  frame.setAttribute("sandbox", "allow-scripts");
  addEventListener("message", (event) => {
    if (event.source !== frame.contentWindow || event.data.type !== "ready") return;
    frame.contentWindow?.postMessage(
      { fm: FRAME_BRIDGE_VERSION, type: "keys", addresses: true },
      "*",
    );
    frame.contentWindow?.postMessage(
      { fm: FRAME_BRIDGE_VERSION, type: "tasks", keys: ["INF-12", "INF-13", "INF-123"] },
      "*",
    );
    frame.contentWindow?.postMessage(
      {
        fm: FRAME_BRIDGE_VERSION,
        type: "entries",
        entries: [{ id: "c-abcdef", label: "A concept", tone: "none" }],
      },
      "*",
    );
    frame.contentWindow?.postMessage(
      { fm: FRAME_BRIDGE_VERSION, type: "initialize", document: event.data.document },
      "*",
    );
  });
  frame.srcdoc = buildFrameDocument({
    csp: frameCsp([]),
    theme: "dark",
    style: "",
    html,
    script: "",
  });
  document.body.replaceChildren(frame);
  const read = () =>
    commands.evaluateInFrame(
      "closing-note",
      `() => {
    const summary = (id) => {
      const node = document.getElementById(id);
      return { text: node.textContent, addresses: [...node.querySelectorAll('a[data-inf-address]')].map(a => a.getAttribute('href')), tasks: [...node.querySelectorAll('[data-inf-key]')].map(key => key.textContent), entries: [...node.querySelectorAll('a[data-inf-entry]')].map(a => a.textContent) };
    };
    return { unsafe: summary('unsafe'), ordinary: summary('ordinary'), rejectedKey: summary('rejected-key'), partialAddress: summary('partial-address'), prefixedAddress: summary('prefixed-address'), partialEntry: summary('partial-entry'), partialKey: summary('partial-key'), composedRejected: summary('composed-rejected'), composedAuthored: { ...summary('composed-authored'), authored: [...document.querySelectorAll('#composed-authored a:not([data-inf-address])')].map(a => a.getAttribute('href')) }, linkedAddress: { ...summary('linked-address'), authored: [...document.querySelectorAll('#linked-address a:not([data-inf-address])')].map(a => a.getAttribute('href')) } };
  }`,
    );
  await expect.poll(read).toEqual({
    unsafe: {
      text: "Read https://example.com and see INF-12 and c-abcdef.",
      addresses: [],
      tasks: ["INF-12"],
      entries: ["c-abcdef"],
    },
    ordinary: {
      text: "See INF-12, c-abcdef and https://example.org.",
      addresses: ["https://example.org"],
      tasks: ["INF-12"],
      entries: ["c-abcdef"],
    },
    rejectedKey: { text: "See INF-13 and INF-12.", addresses: [], tasks: ["INF-12"], entries: [] },
    partialAddress: {
      text: "Read https://example.org/docs and https://example.com.",
      addresses: ["https://example.com"],
      tasks: [],
      entries: [],
    },
    prefixedAddress: {
      text: "Read xhttps://example.org/docs and https://example.com.",
      addresses: ["https://example.com"],
      tasks: [],
      entries: [],
    },
    partialEntry: {
      text: "See c-abcdef-other and c-abcdef.",
      addresses: [],
      tasks: [],
      entries: ["c-abcdef"],
    },
    partialKey: {
      text: "See INF-123-456 and INF-12.",
      addresses: [],
      tasks: ["INF-12"],
      entries: [],
    },
    composedRejected: {
      text: "Read note-https://example.org/https://example.com and https://example.net.",
      addresses: ["https://example.net"],
      tasks: [],
      entries: [],
    },
    composedAuthored: {
      text: "Read note-https://example.org/https://example.com and https://example.net.",
      addresses: ["https://example.net"],
      tasks: [],
      entries: [],
      authored: ["https://example.com/note"],
    },
    linkedAddress: {
      text: "Read https://example.org/docs/guide and https://example.com.",
      addresses: ["https://example.com"],
      tasks: [],
      entries: [],
      authored: ["https://example.com/docs"],
    },
  });
});
