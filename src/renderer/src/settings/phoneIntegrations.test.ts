import type { IntegrationsView, IntegrationView } from "@shared/integrations";
import { describe, expect, it } from "vitest";
import {
  connectionPage,
  connectionsPage,
  type PhoneConnectionEvent,
  type PhoneConnectionFacts,
  type PhoneConnectionOutput,
} from "./phoneIntegrations";

// The rows and steps both phone apps draw for integrations other than Google
// (docs/integrations.md, "From a phone"). The rules on who may send what, across every order of
// events, are tests/phone-integration-rules.bounded.test.ts.

const row = (
  more: Partial<IntegrationView> & Pick<IntegrationView, "id" | "name">,
): IntegrationView =>
  ({
    kind: "mcp",
    account: null,
    health: "ok",
    paused: false,
    actions: [],
    ...more,
  }) as IntegrationView;

const LINEAR = row({
  id: "linear",
  name: "Linear",
  runs: "https://mcp.linear.app/mcp",
  signIn: true,
});
const X = row({ id: "x-1", name: "X", runs: "https://api.x.com/mcp", signIn: true });

const view = (
  integrations: IntegrationView[] = [],
  signingIn?: IntegrationsView["signingIn"],
): IntegrationsView =>
  ({ integrations, ...(signingIn ? { signingIn } : {}) }) as unknown as IntegrationsView;

type Said = PhoneConnectionEvent extends infer E
  ? E extends PhoneConnectionEvent
    ? Omit<E, "fresh">
    : never
  : never;

class Phone {
  facts: PhoneConnectionFacts = {
    home: "harbor",
    takes: true,
    canChange: true,
    reached: true,
    view: view(),
    store: "ready",
  };
  out: PhoneConnectionOutput = {
    state: { at: "closed", cancels: [] },
    step: null,
    waits: false,
    effects: [],
  };
  private names = 0;

  constructor(facts: Partial<PhoneConnectionFacts> = {}) {
    Object.assign(this.facts, facts);
  }

  happen(event: Said): this {
    this.names += 1;
    this.out = connectionPage({
      state: this.out.state,
      event: { ...event, fresh: `n${this.names}` } as PhoneConnectionEvent,
      facts: this.facts,
    });
    return this;
  }

  press(id: string): this {
    return this.happen({ type: "press", id });
  }

  type(values: Record<string, string>, ...filled: string[]): this {
    return this.happen({ type: "typed", values, filled });
  }

  owner(answer: "yes" | "no" | "no-lock" = "yes"): this {
    const ask = this.out.effects.find((effect) => effect.do === "confirm");
    if (!ask) throw new Error("nothing asked its owner");
    return this.happen({ type: "confirmed", id: ask.id, answer });
  }

  /** The home opens the running sign-in's page and its connections name it. */
  page(
    id = "page-1",
    url = "https://linear.app/authorize",
    attempt = this.out.state.attempt,
  ): this {
    this.happen({ type: "page", id, url, port: 53682 });
    this.facts.view = view(this.facts.view?.integrations, {
      name: "Linear",
      page: url,
      ...(attempt ? { attempt } : {}),
    });
    return this.happen({ type: "look" });
  }

  sent(): { channel: string; args: unknown[] }[] {
    return this.out.effects.flatMap((effect) =>
      effect.do === "send" ? [{ channel: effect.channel, args: effect.args }] : [],
    );
  }

  did(): string[] {
    return this.out.effects.map((effect) => effect.do);
  }

  get step() {
    if (!this.out.step) throw new Error("nothing is drawn");
    return this.out.step;
  }

  buttons(): string[] {
    return this.step.buttons.map((button) => button.id);
  }
}

const adding = (what: string, facts?: Partial<PhoneConnectionFacts>) =>
  new Phone(facts).happen({ type: "add", what });
const linear = () => adding("linear").type({ name: "Linear" }).owner();
const managing = (one: IntegrationView, facts?: Partial<PhoneConnectionFacts>) =>
  new Phone({ view: view([one]), ...facts }).happen({ type: "open", id: one.id });

describe("the rows", () => {
  it("lists every connection but Google's and offers all a computer's window can add", () => {
    const google = row({ id: "g", name: "Google", kind: "google" } as IntegrationView);
    const { facts } = new Phone({
      view: view([google, LINEAR, row({ id: "s", name: "Slack", health: "needs_reauth" })]),
    });
    const page = connectionsPage({ facts });
    expect(page.rows.map(({ name, tone }) => [name, tone])).toEqual([
      ["Linear", "ok"],
      ["Slack", "danger"],
    ]);
    expect(page.adds.map((add) => add.what)).toEqual([
      "notion",
      "linear",
      "atlassian",
      "slack",
      "x",
      "discord",
      "mcp",
    ]);
  });

  it("says before the start that nothing can keep a sign-in, and what fixes it", () => {
    const { facts } = new Phone({ store: "no-keyring" });
    const page = connectionsPage({ facts });
    expect(page.blocked).toBe(
      "The secret store on harbor has no keyring yet, so it cannot keep a sign-in. Choose Set up keyring in Settings → Secrets, in Infinitary on a computer.",
    );
    // Where the phone itself can type the keyring's password, the page sends the person there.
    const typed = (store: "locked-typed" | "no-keyring-typed") =>
      connectionsPage({ facts: new Phone({ store }).facts });
    expect(typed("no-keyring-typed").blocked).toBe(
      "The secret store on harbor has no keyring yet, so it cannot keep a sign-in. Set one up in Settings → Secrets approvals.",
    );
    expect(typed("locked-typed").blocked).toBe(
      "The keyring on harbor is locked, so it cannot keep a sign-in. Unlock it with its password in Settings → Secrets approvals.",
    );
    expect(typed("locked-typed").notYet).toBe("harbor cannot keep a sign-in yet");
    // Google's own row says it too, in the words each row that waits carries.
    expect(page.notYet).toBe("harbor cannot keep a sign-in yet");
    expect(connectionsPage({ facts: new Phone({ store: "ready" }).facts }).notYet).toBeUndefined();
    expect(page.adds.filter((add) => !add.off).map((add) => add.what)).toEqual(["mcp"]);
    const step = adding("linear", { store: "no-keyring" }).step;
    expect(step.lines).toEqual([page.blocked]);
    expect(step.form).toBeUndefined();
  });

  it("draws the connections and holds every sign-in until the home said whether it can keep one", () => {
    const { facts } = new Phone({ view: view([LINEAR]), store: null });
    const page = connectionsPage({ facts });
    expect(page.rows.map(({ name }) => name)).toEqual(["Linear"]);
    expect(page.blocked).toBe("Checking whether harbor can keep a sign-in…");
    // Google's own row waits on the same words.
    expect(page).toMatchObject({ notYet: page.blocked, checking: true });
    expect(page.adds.map(({ off, note }) => [off, note])).toEqual(Array(7).fill([true, undefined]));
    // The steps wait with it, and go on once its answer comes.
    const phone = managing(LINEAR, { store: null });
    expect(phone.step.lines).toContain(page.blocked);
    expect(phone.buttons()).toEqual(["check", "remove"]);
    phone.facts.store = "ready";
    expect(phone.happen({ type: "look" }).buttons()).toEqual(["again", "check", "remove"]);
    const after = connectionsPage({ facts: phone.facts });
    expect(after.adds.some((add) => add.off)).toBe(false);
    expect(after).not.toHaveProperty("blocked");
    expect(after).not.toHaveProperty("checking");
  });

  it("says what stands in the way though the connections are still read", () => {
    const page = connectionsPage({
      facts: new Phone({ view: null, store: "no-store" }).facts,
    });
    expect(page.blocked).toBeDefined();
    expect(page.adds).toEqual([]);
  });

  it("claims no check while the home is out of reach", () => {
    const page = connectionsPage({ facts: new Phone({ reached: false, store: null }).facts });
    expect(page.adds).toEqual([]);
    expect(page.blocked).toBeUndefined();
  });

  it("names the update an older home needs, and the place where a phone that may not change looks", () => {
    expect(connectionsPage({ facts: new Phone({ takes: false }).facts }).unable).toContain(
      "harbor",
    );
    expect(connectionsPage({ facts: new Phone({ canChange: false }).facts }).unable).toBe(
      "Sign-ins stay on harbor. Add or remove an integration there.",
    );
  });
});

describe("a sign-in in a browser", () => {
  it("adds under this phone's own name once its owner said yes, and opens only its own page", () => {
    const phone = adding("linear").type({ name: "Linear" });
    expect(phone.sent()).toEqual([]);
    phone.owner();
    const { attempt } = phone.out.state;
    expect(phone.sent()).toEqual([
      {
        channel: "inf:integrations:add",
        args: [
          { name: "Linear", runs: "https://mcp.linear.app/mcp" },
          { signIn: true, attempt },
        ],
      },
    ]);
    expect(phone.out.waits).toBe(true);
    phone.page();
    expect(phone.out.effects).toContainEqual({
      do: "page",
      id: "page-1",
      url: "https://linear.app/authorize",
      port: 53682,
    });
    phone.happen({ type: "listening", id: "page-1", ok: true });
    expect(phone.step.form).toBeUndefined();
    expect(phone.buttons()).toEqual(["page", "cancel"]);
    phone.happen({
      type: "sent",
      id: attempt as string,
      ok: true,
      value: { id: "linear", view: view([LINEAR]) },
    });
    expect(phone.step.title).toBe("Linear is connected on harbor.");
    expect(phone.out.waits).toBe(false);
  });

  it("never shows a page that another sign-in opened", () => {
    const phone = linear().page("page-9", "https://elsewhere.example/authorize", "a-window");
    expect(phone.did()).not.toContain("page");
    expect(phone.step.buttons.map((button) => button.id)).toEqual(["cancel"]);
  });

  it("asks for the address when this phone cannot listen, and refuses one for another sign-in", () => {
    const phone = linear().page().happen({ type: "listening", id: "page-1", ok: false });
    expect(phone.step.form).toMatchObject({ returns: "page-1", fields: [{ id: "address" }] });
    phone.happen({ type: "returned", id: "page-1", pasted: true, status: 400 });
    expect(phone.step.problem).toBeDefined();
    phone.happen({ type: "returned", id: "page-1", pasted: true, status: 200 });
    expect(phone.step.problem).toBeUndefined();
  });

  it("tells the home a cancelled sign-in stopped, and goes back to its steps", () => {
    const phone = linear();
    const { attempt } = phone.out.state;
    phone.press("cancel");
    expect(phone.sent()).toEqual([
      { channel: "inf:integrations:sign-in-cancel", args: [{ attempt }] },
    ]);
    expect(phone.did()).toContain("unlisten");
    expect(phone.out.waits).toBe(false);
    expect(phone.step.form?.fields[0]?.value).toBe("Linear");
    // Its answer comes late, and changes nothing.
    phone.happen({
      type: "sent",
      id: attempt as string,
      ok: true,
      value: { id: "linear", view: view([LINEAR]) },
    });
    expect(phone.step.title).toBe("Add Linear");
  });

  it("says why the home ended a sign-in, takes nothing for it afterwards, and starts again from what was typed", () => {
    const phone = adding("linear")
      .type({ name: "Team issues" })
      .owner()
      .page()
      .happen({ type: "listening", id: "page-1", ok: false });
    const { attempt } = phone.out.state;
    phone.happen({ type: "ended", id: "page-1" });
    expect(phone.did()).toContain("unlisten");
    phone.happen({
      type: "sent",
      id: attempt as string,
      ok: false,
      error: "The sign-in was cancelled.",
    });
    expect(phone.step.problem).toBe("The sign-in was cancelled.");
    expect(phone.step.form).toBeUndefined();
    expect(phone.buttons()).toEqual(["retry", "close"]);
    expect(phone.out.waits).toBe(false);
    // Its page's late return changes nothing.
    phone.happen({ type: "returned", id: "page-1", pasted: true, status: 200 });
    expect(phone.step.problem).toBe("The sign-in was cancelled.");
    phone.press("retry");
    expect(phone.step.form?.fields[0]?.value).toBe("Team issues");
    expect(phone.sent()).toEqual([]);
  });

  it("reads how a sign-in ended when its answer was lost", () => {
    const phone = linear();
    const { attempt } = phone.out.state;
    phone.happen({ type: "sent", id: attempt as string, ok: false, away: true });
    expect(phone.sent()).toEqual([{ channel: "inf:integrations:list", args: [] }]);
    phone.happen({ type: "sent", id: `read:${attempt}`, ok: true, value: view([LINEAR]) });
    expect(phone.step.title).toBe("Linear is connected on harbor.");
  });

  it("says why it was not asked when its owner did not confirm", () => {
    const phone = adding("linear").type({ name: "Linear" }).owner("no-lock");
    expect(phone.sent()).toEqual([]);
    expect(phone.step.problem).toBe(
      "Set a passcode on this phone or tablet first. You confirm each integration change with it.",
    );
  });
});

describe("the services with steps of their own", () => {
  it("gives Slack's page with its manifest to copy, and sends the secret by its field's name", () => {
    const phone = adding("slack");
    expect(phone.step.how[0]?.link?.url).toContain("api.slack.com/apps");
    expect(JSON.parse(phone.step.how[0]?.copy?.value ?? "")).toHaveProperty("oauth_config");
    phone.type({ clientId: "1.2", name: "Slack" }, "clientSecret").owner();
    expect(phone.sent()[0]?.args[1]).toMatchObject({
      app: { clientId: "1.2", clientSecret: { $typed: "clientSecret" } },
    });
  });

  it("shows X's callback address to copy, and reuses an app already kept", () => {
    const phone = adding("x");
    const copies = phone.step.how.flatMap((step) => (step.copy ? [step.copy.value] : []));
    expect(copies).toEqual([expect.stringMatching(/^http:\/\/(localhost|127\.0\.0\.1):\d+\//)]);
    const second = adding("x", { view: view([X]) });
    expect(second.step.choices.map((choice) => choice.id)).toEqual(["app:x-1", "app:"]);
    second.press("app:x-1").type({ name: "X 2" }).owner();
    expect(second.sent()[0]?.args[1]).toMatchObject({ app: { keptFrom: "x-1" } });
  });

  it("takes Discord's token as a key, with no browser to wait for", () => {
    const phone = adding("discord").type({}, "token");
    phone.owner();
    expect(phone.sent()).toEqual([
      {
        channel: "inf:integrations:discord",
        args: [{ ask: "add", token: { $typed: "token" } }],
      },
    ]);
    expect(phone.out.waits).toBe(false);
  });

  it("connects a person's own server, with their own app when they have one", () => {
    const phone = adding("mcp", { store: "no-store" }).press("own-app");
    expect(phone.step.how[0]?.copy?.value).toMatch(/callback/);
    phone.type({ name: "Notes", runs: "https://notes.example/mcp", clientId: "me" }).owner();
    expect(phone.sent()[0]?.args).toEqual([
      { name: "Notes", runs: "https://notes.example/mcp" },
      { signIn: true, attempt: phone.out.state.attempt, app: { clientId: "me" } },
    ]);
  });
});

describe("a connection that stands", () => {
  it("shows what it may do without asking and offers no way to change it", () => {
    const phone = managing(
      row({
        ...LINEAR,
        actions: [
          { name: "read", label: "Read issues", effect: "reads", rule: "allow", enabled: true },
        ] as unknown as IntegrationView["actions"],
      }),
    );
    expect(phone.step.rules?.groups).toEqual([
      expect.objectContaining({ actions: [{ label: "Read issues", rule: expect.any(String) }] }),
    ]);
    expect(phone.buttons()).toEqual(["again", "check", "remove"]);
  });

  it("signs in again under this phone's own name", () => {
    const phone = managing({ ...LINEAR, health: "needs_reauth" })
      .press("again")
      .owner();
    expect(phone.sent()).toEqual([
      {
        channel: "inf:integrations:sign-in-again",
        args: ["linear", { attempt: phone.out.state.attempt }],
      },
    ]);
  });

  it("disconnects after its own ask and its owner's yes", () => {
    const phone = managing(LINEAR).press("remove");
    expect(phone.sent()).toEqual([]);
    phone.press("remove-yes");
    expect(phone.sent()).toEqual([]);
    phone.owner();
    expect(phone.sent()).toEqual([{ channel: "inf:integrations:remove", args: ["linear"] }]);
  });

  it("renews a Discord bot's token alone", () => {
    const bot = row({ id: "d", name: "Discord", kind: "discord", health: "needs_reauth" });
    const discord = { application: "1", servers: [], messageContent: true };
    const phone = managing({ ...bot, discord } as unknown as IntegrationView);
    expect(phone.buttons()).toEqual(["token", "check", "remove"]);
    phone.press("token").type({}, "token").owner();
    expect(phone.sent()).toEqual([
      {
        channel: "inf:integrations:discord",
        args: [{ ask: "token", id: "d", token: { $typed: "token" } }],
      },
    ]);
  });
});
