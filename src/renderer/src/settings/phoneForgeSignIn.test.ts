import type { ForgesView } from "@shared/forges";
import { describe, expect, it } from "vitest";
import {
  type PhoneSignInEvent,
  type PhoneSignInFacts,
  type PhoneSignInOutput,
  signInPage,
} from "./phoneSignIn";

// The step both phone apps draw to sign in to and out of where projects live
// (docs/ios.md, "Code hosts from the phone"): what each host asks, and what a refusal, an expired
// code and an organization that must approve say. The rules on who may send what, across every
// order of events, are tests/phone-forge-sign-in-rules.bounded.test.ts.

const SERVERS: NonNullable<ForgesView["servers"]> = [
  { kind: "github", name: "GitHub Enterprise" },
  { kind: "gitlab", name: "GitLab" },
  { kind: "bitbucket", name: "Bitbucket" },
];

function forges(more: Partial<ForgesView> = {}): ForgesView {
  return {
    signIns: [],
    hosts: [{ host: "github.com", name: "GitHub", tab: "https://github.com" }],
    servers: SERVERS,
    flow: null,
    ended: null,
    ...more,
  } as ForgesView;
}

const held = (host: string, more: Partial<ForgesView["signIns"][number]> = {}) =>
  ({ host, name: host, login: "octo", state: "ok", since: 1, ...more }) as never;

const CODE = {
  host: "github.com",
  userCode: "WDJB-MJHT",
  verificationUri: "https://github.com/login/device",
  expiresAt: 9_000_000_000_000,
};

type Said = PhoneSignInEvent extends infer E
  ? E extends PhoneSignInEvent
    ? Omit<E, "fresh">
    : never
  : never;

class Phone {
  facts: PhoneSignInFacts = {
    home: "harbor",
    takes: true,
    canChange: true,
    reached: true,
    accounts: [],
    providers: [],
    devices: [],
    forges: forges(),
  };
  out: PhoneSignInOutput = { state: { at: "closed", cancels: [] }, step: null, effects: [] };
  private names = 0;

  constructor(facts: Partial<PhoneSignInFacts> = {}) {
    Object.assign(this.facts, facts);
  }

  happen(event: Said): this {
    this.names += 1;
    this.out = signInPage({
      state: this.out.state,
      event: { ...event, fresh: `n${this.names}` } as PhoneSignInEvent,
      facts: this.facts,
    });
    return this;
  }

  press(id: string): this {
    return this.happen({ type: "press", id });
  }

  type(value: string): this {
    return this.happen({ type: "typed", value });
  }

  get ask() {
    return this.out.effects.find((effect) => effect.do === "confirm");
  }

  owner(answer: "yes" | "no" | "no-lock" = "yes"): this {
    if (!this.ask) throw new Error("nothing asked its owner");
    return this.happen({ type: "confirmed", id: this.ask.id, answer });
  }

  answered(value: unknown): this {
    return this.happen({ type: "sent", id: this.out.state.working ?? "", ok: true, value });
  }

  refused(error: string): this {
    return this.happen({ type: "sent", id: this.out.state.working ?? "", ok: false, error });
  }

  /** The home's sign-ins are read again. */
  read(more: Partial<ForgesView>): this {
    this.facts = { ...this.facts, forges: forges(more) };
    return this.happen({ type: "look" });
  }

  sends() {
    return this.out.effects.filter((effect) => effect.do === "send");
  }

  get step() {
    if (!this.out.step) throw new Error("nothing is drawn");
    return this.out.step;
  }

  buttons(): string[] {
    return this.step.buttons.map((button) => button.id);
  }
}

const open = (signIn?: string, facts?: Partial<PhoneSignInFacts>) =>
  new Phone(facts).happen({ type: "forge", ...(signIn ? { signIn } : {}) });

describe("GitHub, with a code", () => {
  it("asks its owner, shows the code, and says who signed in", () => {
    const phone = open().press("host:github");
    expect(phone.ask).toMatchObject({ reason: "Sign in to GitHub on harbor" });
    expect(phone.sends()).toEqual([]);
    phone.owner();
    expect(phone.sends()).toMatchObject([{ channel: "inf:forges:sign-in", args: ["github.com"] }]);
    phone.answered(CODE);
    expect(phone.step.code).toBe("WDJB-MJHT");
    phone.press("copy-open");
    expect(phone.out.effects).toEqual([
      { do: "copy", text: "WDJB-MJHT" },
      { do: "open", url: CODE.verificationUri },
    ]);
    phone.read({ flow: CODE }).read({ signIns: [held("github.com", { since: 5 })] });
    expect(phone.step).toMatchObject({
      title: "harbor is signed in to GitHub",
      lines: ["Signed in as octo."],
    });
  });

  it("keeps the step, with its way on, when its owner says no or has no passcode", () => {
    const phone = open("github.com").owner("no");
    expect(phone.buttons()).toEqual(["go", "cancel"]);
    expect(phone.press("go").owner("no-lock").step.problem).toBe(
      "Set a passcode on this phone or tablet first. You confirm each sign-in with it.",
    );
    expect(phone.sends()).toEqual([]);
  });

  it("says an expired code expired, and asks again for a new one", () => {
    const phone = open("github.com").owner().answered(CODE).read({ flow: CODE });
    phone.read({ ended: { host: "github.com", end: "expired" } as never });
    expect(phone.step).toMatchObject({ problem: "The code expired." });
    expect(phone.step.buttons[0]).toMatchObject({ id: "retry", label: "Get a new code" });
    expect(phone.press("retry").ask).toBeDefined();
  });

  it("stops only the code it started", () => {
    const mine = open("github.com").owner().answered(CODE).read({ flow: CODE });
    expect(mine.press("cancel").sends()).toMatchObject([{ channel: "inf:forges:cancel" }]);
    const taken = open("github.com").owner().answered(CODE);
    taken.facts = { ...taken.facts, forges: forges({ flow: { ...CODE, userCode: "ELSE-WHERE" } }) };
    expect(taken.press("cancel").sends()).toEqual([]);
    const lost = open("github.com").owner();
    lost.happen({ type: "sent", id: lost.out.state.working ?? "", ok: false, away: true });
    expect(lost.read({ flow: CODE }).step.code).toBe("WDJB-MJHT");
    expect(lost.press("cancel").sends()).toEqual([]);
  });

  it("stops a code it left before the home named it, once the home does", () => {
    const phone = open("github.com").owner();
    const id = phone.out.state.working ?? "";
    expect(phone.happen({ type: "closed" }).sends()).toEqual([]);
    expect(phone.happen({ type: "sent", id, ok: true, value: CODE }).out.effects).toEqual([
      { do: "refresh" },
    ]);
    expect(phone.read({ flow: CODE }).sends()).toMatchObject([{ channel: "inf:forges:cancel" }]);
  });

  it("stops a code again after contact comes back, only while that one still runs", () => {
    const lost = () => {
      const phone = open("github.com").owner().answered(CODE).read({ flow: CODE }).press("cancel");
      const id = phone.sends()[0]?.id ?? "";
      return phone.happen({ type: "sent", id, ok: false, away: true }).happen({ type: "reached" });
    };
    expect(lost().out.effects).toEqual([{ do: "refresh" }]);
    expect(lost().read({ flow: CODE }).sends()).toMatchObject([{ channel: "inf:forges:cancel" }]);
    const other = lost().read({ flow: { ...CODE, userCode: "ELSE-WHERE" } });
    expect(other.sends()).toEqual([]);
    expect(other.out.state.cancels).toEqual([]);
  });
});

describe("a server's key", () => {
  const key = (kind: string, address?: string) => {
    const phone = open().press(`server:${kind}`);
    return phone.type(address ?? phone.step.field?.value ?? "");
  };

  it("takes GitHub Enterprise's address, then its key, which only the app holds", () => {
    const phone = key("github", "https://git.example.com/team/app");
    expect(phone.step.field).toMatchObject({ secret: true, held: true });
    phone.happen({ type: "ready" });
    expect(phone.ask).toMatchObject({
      typed: true,
      reason: "Sign in to git.example.com on harbor",
    });
    phone.owner();
    expect(phone.sends()).toMatchObject([
      {
        channel: "inf:forges:sign-in-key",
        args: [{ kind: "github", address: "git.example.com" }],
        typed: "key",
      },
    ]);
    phone.answered({ ok: false, problem: "refused", host: "git.example.com" });
    expect(phone.step.problem).toBe(
      "git.example.com did not accept that key. Make a new one and try again.",
    );
    phone.happen({ type: "ready" }).owner();
    phone.answered({ ok: true, host: "git.example.com" });
    expect(phone.step.title).toBe("harbor is signed in to git.example.com");
  });

  it("signs in to GitHub itself with a code when its own address is typed", () => {
    expect(key("github", "github.com").owner().sends()).toMatchObject([
      { channel: "inf:forges:sign-in" },
    ]);
  });

  it("says what an address looks like when what was typed is none", () => {
    const phone = key("github", "/tmp");
    expect(phone.step.problem).toContain("Enter your GitHub Enterprise address");
    expect(phone.step.field?.value).toBe("/tmp");
  });

  it("names Bitbucket's token page and the scopes it needs", () => {
    const phone = key("bitbucket");
    expect(phone.step.lines.join(" ")).toContain("Atlassian account");
    expect(phone.step.lines.join(" ")).toContain("scopes");
    phone.press("open-key");
    expect(phone.out.effects).toMatchObject([{ do: "open" }]);
  });

  it("offers GitLab a key, or a code with the person's own application", () => {
    const phone = key("gitlab");
    expect(phone.step.choices.map((choice) => choice.id)).toEqual(["use-key", "use-code"]);
    phone.press("use-code").press("copy-command");
    const redirect = "https://gitlab.com/oauth/device";
    expect(phone.out.effects).toEqual([{ do: "copy", text: redirect }]);
    expect(JSON.stringify(phone.step).split(redirect)).toHaveLength(2);
    phone.type("app-12345678901234567890").owner();
    expect(phone.sends()).toMatchObject([
      {
        channel: "inf:forges:sign-in-browser",
        args: [
          { kind: "gitlab", address: "gitlab.com", applicationId: "app-12345678901234567890" },
        ],
      },
    ]);
    phone.answered({ ...CODE, host: "gitlab.com" });
    expect(phone.step.code).toBe("WDJB-MJHT");
  });

  const ID = "app-12345678901234567890";

  it("goes back to the Application ID a server does not accept, with why and the way with a key", () => {
    const phone = open("gitlab.com").press("use-code").type(ID).owner();
    phone.refused("refused");
    phone.read({ ended: { host: "gitlab.com", end: "failed", problem: "not-found" } as never });
    expect(phone.step.field?.value).toBe(ID);
    expect(phone.step.problem).toContain("did not find this application");
    expect(phone.buttons()).toContain("use-key");
    expect(phone.type(ID).step.problem).toBeUndefined();
    expect(phone.ask).toBeDefined();
  });
});

describe("a project waiting for its sign-in", () => {
  const WAITS = { host: "github.com", project: "acme/app", card: "project-setup:1", since: 1 };
  const block = {
    kind: "not-approved" as const,
    organization: "acme",
    page: "https://github.com/settings/connections",
  };
  const added = () =>
    new Phone().happen({ type: "setup", card: WAITS.card } as never).read({ waiting: [WAITS] });

  it("opens its step after Add, and asks its owner only on a press", () => {
    const phone = added();
    expect(phone.step.lines).toEqual([
      "acme/app waits for this sign-in and is added by itself after it.",
    ]);
    expect(phone.ask).toBeUndefined();
    expect(phone.press("go").ask).toBeDefined();
  });

  it("opens nothing for a project another card waits with", () => {
    const phone = new Phone().happen({ type: "setup", card: "project-setup:2" } as never);
    expect(phone.out.watching).toBe(true);
    expect(phone.read({ waiting: [WAITS] }).out.step).toBeNull();
  });

  it("names the organization that must approve, and a terminal only as the last way", () => {
    const phone = added().read({
      signIns: [held("github.com")],
      waiting: [{ ...WAITS, block }],
    });
    expect(phone.step.title).toContain("acme");
    expect(phone.step.foot).toContain("the last way");
    expect(phone.buttons()).toEqual(["open-organization", "again", "close"]);
    expect(phone.press("open-organization").out.effects).toEqual([{ do: "open", url: block.page }]);
    expect(phone.press("again").ask).toBeDefined();
  });

  it("opens the organization's step once the new sign-in meets it, each time it does", () => {
    const signedIn = (since: number) => [held("github.com", { since })];
    const phone = added().press("go").owner().answered(CODE);
    phone.read({ signIns: signedIn(5), waiting: [WAITS] });
    expect(phone.buttons()).toEqual(["done"]);
    phone.read({ signIns: signedIn(5), waiting: [{ ...WAITS, since: 6, block }] });
    expect(phone.buttons()).toEqual(["open-organization", "again", "close"]);

    phone.press("again").owner().answered(CODE);
    phone.read({ signIns: signedIn(7), waiting: [{ ...WAITS, since: 6, block }] });
    expect(phone.buttons()).toEqual(["done"]);
    phone.press("done").read({ signIns: signedIn(7), waiting: [{ ...WAITS, since: 6, block }] });
    expect(phone.out.step).toBeNull();
    phone.read({ signIns: signedIn(7), waiting: [{ ...WAITS, since: 8, block }] });
    expect(phone.step.title).toContain("acme");
  });

  it("opens the organization's step when one reading holds both the new sign-in and its refusal", () => {
    const phone = added().press("go").owner().answered(CODE);
    phone.read({
      signIns: [held("github.com", { since: 5 })],
      waiting: [{ ...WAITS, since: 6, block }],
    });
    expect(phone.buttons()).toEqual(["open-organization", "again", "close"]);
  });

  it("goes on to the other host a card's projects wait on", () => {
    const other = { ...WAITS, host: "gitlab.com", project: "acme/site" };
    const phone = added();
    phone
      .read({ waiting: [WAITS, other] })
      .press("go")
      .owner()
      .answered(CODE);
    const signIns = [held("github.com", { since: 5 })];
    phone.read({ signIns, waiting: [WAITS, other] }).read({ signIns, waiting: [other] });
    expect(phone.step.lines[0]).toContain("acme/site");
    expect(phone.press("go").step.choices.map(({ id }) => id)).toEqual(["use-key", "use-code"]);
  });
});

describe("a sign-in already held", () => {
  const manage = (more = {}) =>
    new Phone({ forges: forges({ signIns: [held("github.com", more)] }) }).happen({
      type: "forge-manage",
      key: "github.com",
    });

  it("is taken away only after its own question and its owner's yes", () => {
    const phone = manage().press("out");
    expect(phone.ask).toBeUndefined();
    phone.press("out-yes");
    expect(phone.ask).toMatchObject({ reason: "Sign out of GitHub on harbor" });
    phone.owner();
    expect(phone.sends()).toMatchObject([{ channel: "inf:forges:sign-out", args: ["github.com"] }]);
    expect(phone.answered({ ok: true }).out.step).toBeNull();
  });

  it("is made again where it lapsed, and says when a computer's terminal made it", () => {
    expect(manage({ state: "needs_reauth" }).step.buttons[0]).toMatchObject({
      id: "again",
      tone: "primary",
    });
    expect(manage({ way: "cli", state: "needs_reauth" }).buttons()).toEqual(["out"]);
  });

  it("is only shown on a phone that only reads", () => {
    const phone = open("github.com", { canChange: false });
    expect(phone.ask).toBeUndefined();
    expect(phone.buttons()).toEqual(["close"]);
  });
});

describe("a card that names one account", () => {
  const signIns = [held("github.com", { user: "7" })];

  it("shows that account where it is signed in", () => {
    const phone = open("github.com#7", { forges: forges({ signIns }) });
    expect(phone.ask).toBeUndefined();
    expect(phone.step.lines).toContain("Signed in as octo.");
  });

  it("signs in to it beside another account on the host", () => {
    const phone = open("github.com#8", { forges: forges({ signIns }) }).owner();
    expect(phone.sends()).toMatchObject([{ args: ["github.com"] }]);
  });
});

describe("a computer that runs work", () => {
  const device = (more = {}) =>
    ({
      deviceId: "work",
      name: "mini",
      onThisMac: false,
      signIns: { forges: { signIns: [], hosts: forges().hosts, servers: SERVERS } },
      ...more,
    }) as never;

  it("is the one asked, and its code is followed by its own name", () => {
    const phone = new Phone({ devices: [device()] })
      .happen({ type: "forge", deviceId: "work" })
      .press("host:github")
      .owner();
    expect(phone.sends()).toMatchObject([{ args: ["github.com", "work"] }]);
    phone.answered({ signInId: "s1" });
    phone.facts = {
      ...phone.facts,
      devices: [
        device({
          flows: [
            {
              signInId: "s1",
              phase: "waiting",
              notice: { userCode: "ABCD-EFGH", url: CODE.verificationUri },
            },
          ],
        }),
      ],
    };
    expect(phone.happen({ type: "look" }).step.code).toBe("ABCD-EFGH");
    expect(phone.press("cancel").sends()).toMatchObject([
      { channel: "inf:auth:cancel", args: ["s1"] },
    ]);
  });
});
