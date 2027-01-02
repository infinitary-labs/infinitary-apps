import { expect, test } from "vitest";
import { noteChange } from "../../app/sentChanges";
import modelsPage from "../../settings/phoneModelsPage.ts?raw";
import { type PhoneDescribe, SEALED, settingsPageOf } from "../../settings/phoneSettingsPage";
import { RowPages, rowPageCalls } from "./rowPages";

/**
 * The browser's own part of the Settings pages that change (docs/ios.md): it
 * sends each request as the script gives it, fills a sealed row's hole with
 * the field's words and hands them to nothing else, and says when an answer
 * was lost. The page here is this test's own, since no page has a sealed row
 * yet.
 */
const KEY = "typed-key-words";

const sealedPage: PhoneDescribe = ({ facts }) => ({
  title: "Key",
  reads: [{ as: "kept", channel: "kept" }],
  rows: [
    {
      id: "key",
      kind: "sealed",
      label: "Key",
      standing: facts.answers.kept ? "Saved" : "None",
      send: "Save",
      does: {
        request: () => ({ channel: "save", args: ["service", { key: { [SEALED]: "key" } }] }),
        confirm: { by: "tap" },
        rereads: ["kept"],
      },
    },
  ],
});

function browser(save: () => Promise<unknown>) {
  const calls: [string, unknown[]][] = [];
  const heard: string[] = [];
  const step = settingsPageOf({ page: sealedPage });
  const pages = new RowPages(
    {
      kept: async (...args) => calls.push(["kept", args]) && true,
      save: (...args) => {
        calls.push(["save", args]);
        return save();
      },
    },
    () => ({ name: "harbor", reached: true, canChange: true }),
    (input) => {
      const out = step(input);
      heard.push(JSON.stringify([input, out]));
      return out;
    },
  );
  pages.open("page");
  return { pages, heard, sent: () => calls.filter(([name]) => name === "save"), calls };
}

const settled = () => new Promise((done) => setTimeout(done));

test("a typed key leaves in its one request and reaches the script nowhere", async () => {
  const { pages, heard, sent } = browser(async () => true);
  await settled();
  pages.seal("key", KEY);
  // A second press while the first is on its way sends nothing.
  pages.seal("key", KEY);
  await settled();
  expect(sent()).toEqual([["save", ["service", { key: KEY }]]]);
  expect(heard.length).toBeGreaterThan(3);
  expect(heard.filter((each) => each.includes(KEY))).toEqual([]);
});

test("a lost answer is never sent again, and the page reads what the computer holds", async () => {
  const { pages, sent, calls } = browser(async () => {
    noteChange({ phase: "sent", id: 7 } as never);
    await settled();
    noteChange({ phase: "settled", id: 7, outcome: "lost" } as never);
    throw new Error("The connection closed.");
  });
  await settled();
  const before = calls.filter(([name]) => name === "kept").length;
  pages.seal("key", KEY);
  await settled();
  await settled();
  expect(sent()).toHaveLength(1);
  expect(pages.shown()?.problem).toMatchObject({ row: "key" });
  expect(pages.shown()?.problem?.text).not.toContain("The connection closed.");
  expect(calls.filter(([name]) => name === "kept").length).toBe(before + 1);
});

test("makes every request a page names", () => {
  // An API that has each of its parts, so only the list's own names are read.
  const api = new Proxy({}, { get: () => new Proxy({}, { get: () => async () => null }) });
  const calls = Object.keys(rowPageCalls(api as never));
  const named = new Set(modelsPage.match(/(?<=")inf:[a-z:-]+(?=")/g));
  expect(named.size).toBeGreaterThan(10);
  expect([...named].filter((channel) => !calls.includes(channel))).toEqual([]);
});
