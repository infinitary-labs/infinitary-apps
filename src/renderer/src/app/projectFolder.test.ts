import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pickProjectFolder } from "./projectFolder";

/**
 * The folder starters add a picked folder as a project (docs/first-launch.md,
 * "The stage greeting"), except one inside a project that fixed an account:
 * that one is saved only once the person chose the new project's account
 * (docs/subscriptions-tab.md, "A project's Account"), which its setup card asks.
 */
const offer = {
  proposed: { key: "acct_b", name: "Claude Studio", serves: true },
  accounts: [{ key: "acct_b", name: "Claude Studio" }],
};

const added = { repo: { id: "r-dome", name: "dome" }, created: true };

let setup: ReturnType<typeof vi.fn>;
let offerFolder: ReturnType<typeof vi.fn>;
let accountOffer: ReturnType<typeof vi.fn>;

beforeEach(() => {
  setup = vi.fn(async () => added);
  offerFolder = vi.fn(async () => ({ kind: "card", cardId: "card-project-setup-1" }));
  accountOffer = vi.fn(async () => null);
  vi.stubGlobal("window", {
    infinitary: {
      app: { chooseFolder: vi.fn(async () => "/work/observatory/dome") },
      projects: { accountOffer },
      repos: { setup, offerFolder },
    },
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("picking a folder as a project", () => {
  it("raises the setup card and saves nothing for a folder inside a project that fixed an account", async () => {
    accountOffer.mockResolvedValue(offer);
    await expect(pickProjectFolder()).resolves.toEqual({ kind: "asked" });
    expect(offerFolder).toHaveBeenCalledWith("/work/observatory/dome");
    expect(setup).not.toHaveBeenCalled();
  });

  it("adds any other folder at once", async () => {
    const pick = await pickProjectFolder();
    expect(pick).toEqual({ kind: "added", result: added });
    expect(setup).toHaveBeenCalledWith({ kind: "adopt", path: "/work/observatory/dome" });
    expect(offerFolder).not.toHaveBeenCalled();
  });

  it("leaves the question to the core when it cannot be read, which refuses such a folder in words", async () => {
    accountOffer.mockRejectedValue(new Error("No handler registered"));
    setup.mockRejectedValue(
      new Error("This folder is inside a project that uses only Claude Studio."),
    );
    await expect(pickProjectFolder()).resolves.toEqual({
      kind: "refused",
      text: "This folder is inside a project that uses only Claude Studio.",
    });
  });
});
