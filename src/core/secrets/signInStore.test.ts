import type { SignInStore } from "@shared/integrations";
import type { SecretsView } from "@shared/secrets";
import { describe, expect, it } from "vitest";
import { signInStoreOf } from "./signInStore";

// Whether the home can keep a new sign-in, which a phone says before the person starts
// (docs/integrations.md, "From a phone").

type Standing = Pick<SecretsView, "availability" | "setup" | "restart" | "unanswered">;

describe("whether Secrets can keep a new sign-in", () => {
  it.each<[string, Standing, SignInStore]>([
    ["opened storage", { availability: "available" }, "ready"],
    ["storage the first key sets up", { availability: "uninitialized" }, "ready"],
    ["an app built without protected storage", { availability: "not-enabled" }, "off"],
    ["locked storage", { availability: "locked" }, "locked"],
    [
      "a store with no keyring",
      { availability: "unavailable", setup: "no-keyring" } as Standing,
      "no-keyring",
    ],
    ["no store at all", { availability: "unavailable", setup: "no-store" } as Standing, "no-store"],
    ["a question nobody answered", { availability: "locked", unanswered: true }, "unanswered"],
    ["a restart owed", { availability: "available", restart: true }, "restart"],
    ["a lost key", { availability: "lost" }, "repair"],
    ["changed storage", { availability: "tampered" }, "repair"],
    ["storage that does not open", { availability: "unavailable" }, "unavailable"],
  ])("reads %s", (_, view, store) => {
    expect(signInStoreOf(view)).toBe(store);
  });
});
