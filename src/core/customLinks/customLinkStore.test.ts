// INA-12: a work computer reports the inverse links it holds, a failed write included.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { customLinkMirrorFile } from "./customLinkStore";

const root = mkdtempSync(join(tmpdir(), "custom-links-"));
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("a work computer's custom link file", () => {
  const link = {
    remoteProviderId: "fm-custom-88c3cd5180626d69",
    homeProviderId: "fm-custom-173241c7acccedc0",
    models: [
      {
        homeModelId: "accounts/fireworks/models/glm-5.3-flash",
        remoteModelId: "accounts/fireworks/models/glm-5.3-flash",
      },
    ],
  };

  it("holds links it could not write and saves them with the next write", () => {
    const folder = join(root, "data");
    const path = join(folder, "custom-links.json");
    const store = customLinkMirrorFile(path);
    store.write([link]);
    expect(store.read()).toEqual([link]);
    mkdirSync(folder);
    store.write(store.read());
    expect(customLinkMirrorFile(path).read()).toEqual([link]);
  });
});
