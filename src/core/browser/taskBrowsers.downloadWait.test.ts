import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { type FakePage, harness } from "../../../tests/helpers/taskBrowserStandIn";
import type * as downloadKeys from "./downloadKeys";
import { DOWNLOAD_READ_WAIT_MS } from "./pageNotices";

/**
 * An answer waits only so long for a download to be read for keys, and the
 * file's place is told once it has been (INF-17665's review of the downloads
 * part; docs/task-browser.md, "A key in a download"). The real reading runs,
 * held back as a file of many gigabytes would be.
 */

const gate = vi.hoisted(() => {
  let open = (): void => {};
  return { shut: new Promise<void>((resolve) => (open = resolve)), open: () => open() };
});

vi.mock("./downloadKeys", async (original) => {
  const real = await original<typeof downloadKeys>();
  return {
    ...real,
    readKeysHidden: async (...args: Parameters<typeof real.readKeysHidden>) => {
      await gate.shut;
      return real.readKeysHidden(...args);
    },
  };
});

afterEach(() => vi.useRealTimers());

it("answers while a large download is still being read, then says where the file is", async () => {
  const h = harness();
  const browser = h.browsers.forTask("t1");
  await browser.navigate({ url: "https://keys.example/" });
  const handle = { session: h.browsers.session, generation: 1 };
  await h.browsers.takeControl("t1", handle);
  await h.browsers.returnControl("t1", handle);
  const target = (h.pages[0] as FakePage).opened.onDownload({
    url: "https://keys.example/new",
    name: "export.csv",
    bytes: 0,
  });
  if (!target) throw new Error("the core refused the download");
  writeFileSync(target.path, "date,total\n2026-12-24,4\n");
  target.done({ state: "completed", bytes: 24 });

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const waiting = browser.inspect({});
  await vi.advanceTimersByTimeAsync(DOWNLOAD_READ_WAIT_MS);
  expect((await waiting).text).toContain('Still downloading: "export.csv"');
  vi.useRealTimers();

  gate.open();
  await vi.waitFor(async () =>
    expect((await browser.inspect({})).text).toContain(
      `- ${join(h.evidence, "t1", "downloads", "export.csv")} (`,
    ),
  );
});
