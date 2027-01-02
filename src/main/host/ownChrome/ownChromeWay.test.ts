import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import * as chrome from "../chrome/findChrome";
import { type OwnChromeWayOptions, ownChromeWay } from "./ownChromeWay";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("offers an unlisted extension in packaged alphas only when Chrome is installed", () => {
  const program = join("fixture", "chrome");
  const found = vi.spyOn(chrome, "findChrome");
  const options: Omit<OwnChromeWayOptions, "packaged" | "version"> = {
    folder: "fixture",
    appDir: "fixture",
    keyStore: undefined,
    platform: "darwin",
    clipboard: { readText: () => "", keep: () => undefined, clear: () => {}, empty: () => true },
    claims: () => false,
    log: () => {},
  };
  const versions = [
    ["1.2.3", false],
    ["1.2.3-beta.4", false],
    ["1.2.3-alpha.4", true],
  ] as const;
  for (const [version, alpha] of versions) {
    for (const packaged of [false, true]) {
      for (const installed of [false, true]) {
        found.mockReturnValue(installed ? program : undefined);
        for (const override of [false, true]) {
          found.mockClear();
          vi.stubEnv("INFINITARY_OWN_CHROME_PROGRAM", override ? program : undefined);
          const sourceOverride = !packaged && override;
          const expected =
            sourceOverride || (packaged && alpha && installed)
              ? undefined
              : installed
                ? "not-listed"
                : "no-chrome";
          expect(
            ownChromeWay({ ...options, packaged, version }).way?.cannot(),
            JSON.stringify({ version, packaged, installed, override }),
          ).toBe(expected);
          expect(found).toHaveBeenCalledTimes(sourceOverride ? 0 : 1);
        }
      }
    }
  }
});
