import { expect, test } from "vitest";
import { commands } from "vitest/browser";
import phoneHost from "../../ios/Infinitary/InfinitaryApp/CardAssets/CardHost.generated.js?raw";
import { closingNoteFrameCases } from "../helpers/closingNoteFrameFixture";

// The approved closing-note plan keeps rejected references plain without removing existing task navigation.
test("the generated phone card host preserves ordinary links around a rejected closing reference", async () => {
  const messages: unknown[] = [];
  const parent = document.createElement("iframe");
  document.body.appendChild(parent);
  const phone = parent.contentWindow as unknown as Window & {
    webkit: {
      messageHandlers: { cardHost: { postMessage: (value: unknown) => Promise<unknown> } };
    };
    phoneCard: { mount: (value: unknown) => Promise<void> };
  };
  phone.webkit = {
    messageHandlers: {
      cardHost: {
        postMessage: async (value) => {
          messages.push(value);
          return [];
        },
      },
    },
  };
  const script = phone.document.createElement("script");
  script.textContent = phoneHost;
  phone.document.head.appendChild(script);
  const body = closingNoteFrameCases.phone.body;
  await phone.phoneCard.mount({
    body,
    theme: "dark",
    fill: [],
    readOnly: false,
    actions: [],
    width: "regular",
    keys: ["INF-12"],
  });
  const frame = phone.document.querySelector("iframe");
  if (!frame) throw new Error("Phone card host did not create its frame");
  const read = () =>
    commands.evaluateInFrame(
      { title: "Card body" },
      `() => ({
    text: document.querySelector('p').textContent,
    addresses: [...document.querySelectorAll('a[data-inf-address]')].map(a => a.getAttribute('href')),
    tasks: [...document.querySelectorAll('[data-inf-key]')].map(key => key.textContent)
  })`,
    );
  await expect.poll(read).toEqual({
    text: "Read https://example.com, see INF-12 and https://example.org.",
    addresses: ["https://example.org"],
    tasks: ["INF-12"],
  });
  await commands.evaluateInFrame(
    { title: "Card body" },
    `() => document.querySelector('[data-inf-key="INF-12"] a[data-inf-key-part="number"]').click()`,
  );
  await expect.poll(() => messages).toContainEqual({ type: "task", key: "INF-12" });
});
