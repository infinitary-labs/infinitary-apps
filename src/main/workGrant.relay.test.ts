import { describe, expect, it } from "vitest";
import { ANOTHER_USER, home } from "../../tests/helpers/connectionHome";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { claimLink } from "../core/devices/dial";
import type { FirstMates } from "../core/devices/firstMates";
import { JoinedHome } from "../core/devices/joinedHome";
import { WorkGrant } from "./workGrant";

/** A window keeps the relay its home named (docs/relay.md, "On a device"). */
describe("the work grant a window follows", () => {
  it("keeps a window's saved relay when the grant its work follows names none", async () => {
    const at = await home({ pairing: { joinsFromAnotherMac: true } });
    const { link } = at.pairing.invite({ kind: "mac", at: at.at });
    await at.connection.settled();
    const grant = await claimLink(link, { kind: "mac", name: "Mini", user: ANOTHER_USER });
    // The work's own folder, from a version that kept no relay beside the grant.
    const workDir = scratchDir("infinitary-relay-work-");
    new JoinedHome(workDir, () => {}).join(grant, 1);
    const window = new JoinedHome(scratchDir("infinitary-relay-window-"), () => {});
    window.join({ ...grant, relay: "relay.example.net:7443" }, 1);
    const joined = window.read();
    if (!joined) throw new Error("the window kept no grant");

    new WorkGrant({ workDir, joined: window, firstMates: {} as FirstMates }).follow(joined);
    expect(window.read()?.grant.relay).toBe("relay.example.net:7443");
  });
});
