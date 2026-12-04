import { FRAME_BRIDGE_VERSION } from "@shared/plugins/bridge";
import { frameCsp } from "@shared/plugins/containment";
import { buildFrameDocument } from "@shared/plugins/frameDocument";
import { expect, test } from "vitest";
import { commands } from "vitest/browser";
import { closingNoteFrameCases } from "../helpers/closingNoteFrameFixture";

// The approved closing-note plan keeps ordinary navigation while rejected reference destinations stay plain.
test("closing notes preserve task, knowledge and ordinary address links around rejected references", async () => {
  const { unsafe, ordinary, rejectedKey } = closingNoteFrameCases;
  const html = `<div id="unsafe">${unsafe.body}</div><div id="ordinary">${ordinary.body}</div><div id="rejected-key">${rejectedKey.body}</div>`;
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
      { fm: FRAME_BRIDGE_VERSION, type: "tasks", keys: ["INF-12", "INF-13"] },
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
      return { text: node.textContent, addresses: [...node.querySelectorAll('a[data-inf-address]')].map(a => a.getAttribute('href')), tasks: [...node.querySelectorAll('a[data-inf-task]')].map(a => a.textContent), entries: [...node.querySelectorAll('a[data-inf-entry]')].map(a => a.textContent) };
    };
    return { unsafe: summary('unsafe'), ordinary: summary('ordinary'), rejectedKey: summary('rejected-key') };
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
  });
});
