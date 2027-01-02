import { PROTOCOL_VERSION } from "@shared/ipc";
import { expect, it } from "vitest";
import { lookFor } from "./cardCompatibility";
import { CONTRACT_CHANGES } from "./contractChanges";
import { unreadLook } from "./viewHello";

/**
 * DigitalOcean is a fourth cloud provider (`cloud-provider-digitalocean.md`).
 * A view from before reads the cloud row's provider strictly, so one unknown
 * provider name would cost it the whole integrations view.
 * Data: a DigitalOcean account's row and an E2B account's, as a home sends them.
 */
const row = (provider: "e2b" | "digitalocean") => ({
  id: provider,
  kind: "cloud-sandboxes",
  name: provider === "e2b" ? "E2B" : "DigitalOcean",
  account: null,
  health: "ok",
  paused: false,
  actions: [],
  cloud: {
    provider,
    limitUsd: 10,
    leaseMinutes: 30,
    usedUsd: 0,
    tasks: [],
    allowed: [],
  },
});
const view = { integrations: [row("e2b"), row("digitalocean")] };
const seen = (value: object, changes: readonly string[]) =>
  lookFor(
    "inf:integrations:list",
    value,
    unreadLook({ protocolVersion: PROTOCOL_VERSION, changes: [...changes] }),
  );
const older = CONTRACT_CHANGES.names.filter((name) => name !== "cloud-provider-digitalocean");

it("sends an older view no DigitalOcean account row, and keeps the others", () => {
  expect(seen(view, older)).toEqual({ integrations: [row("e2b")] });
});

it("sends a view that lists the change all of it", () => {
  expect(seen(view, CONTRACT_CHANGES.names)).toEqual(view);
});
