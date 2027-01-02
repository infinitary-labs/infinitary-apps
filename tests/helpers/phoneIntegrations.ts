import type { Core } from "@core/index";
import { MCP_OWN_APP_PORT, MCP_SIGN_IN_PICKS, mcpOwnAppReturn } from "@shared/integrations";
import { portFree } from "./claimedPort";
import { serveDiscord } from "./discordStandIn";
import { disposableCustody, standInKeyring } from "./disposableCustody";
import { serveSignInNotes } from "./mcpSignInStandIn";
import { serveSlack } from "./slackStandIn";
import { serveX } from "./xStandIn";

/**
 * The phone's integrations parts: one stand-in for each kind of sign-in, all
 * on this computer. Notion and a person's own server let an app register
 * itself, Slack and X take only the person's own app, and Discord takes a
 * bot's token. The test plays the person's browser: it approves on the page
 * the computer opened and reads the address the sign-in sends it back to.
 * Nobody signs in to anything real and nothing leaves this computer.
 */

const SLACK_APP = { id: "30783181203.12823211213939", secret: "phone-slack-secret" };
const X_APP = { id: "phone-x-client-id" };
const DISCORD_TOKEN = "phone-discord-token";

/**
 * The requests that add, renew or remove a sign-in, which each need their owner's yes, and those
 * that set what an integration may do without asking, which a phone never sends.
 */
const HEARD = [
  "inf:integrations:add",
  "inf:integrations:sign-in-again",
  "inf:integrations:remove",
  "inf:integrations:discord",
  "inf:integrations:rule",
  "inf:integrations:group-rule",
  "inf:integrations:configure",
  "inf:integrations:forget-place",
];

/** Before the core starts, which reads where each service is as its integrations start. */
export async function startPhoneIntegrations() {
  const custody = disposableCustody();
  const notion = await serveSignInNotes("modern");
  const own = await serveSignInNotes("modern");
  const slack = await serveSlack({
    id: SLACK_APP.id,
    secret: SLACK_APP.secret,
    redirect: mcpOwnAppReturn(),
  });
  const x = await serveX({ id: X_APP.id, redirect: mcpOwnAppReturn() });
  const discord = await serveDiscord({ token: DISCORD_TOKEN });
  const env = {
    INFINITARY_SLACK_URL: slack.notes.url,
    INFINITARY_X_URL: x.notes.url,
    INFINITARY_DISCORD_URL: discord.url,
  };
  const before = Object.keys(env).map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, env);

  const asked: string[] = [];
  const pages: { url: string; id: string; port: number }[] = [];
  let stop = () => {};
  let storeSaid = Promise.resolve();
  let sayStore = () => {};

  const state = async (core: Core) => {
    const view = await core.dispatch("inf:integrations:list", []);
    return {
      asked: [...asked],
      pages: pages.length,
      waiting: view.signingIn?.name ?? null,
      rows: view.integrations
        .filter(({ kind }) => kind === "mcp" || kind === "discord")
        .map(({ id, name, health }) => ({ id, name, health })),
      tokensTried: discord.requests.length,
      own: own.url,
      back: mcpOwnAppReturn(),
      slack: SLACK_APP,
      x: X_APP,
      discord: DISCORD_TOKEN,
    };
  };
  const rowNamed = async (core: Core, name: string) => {
    const view = await core.dispatch("inf:integrations:list", []);
    const row = view.integrations.find((entry) => entry.name === name);
    if (!row) throw new Error(`${name} is not connected on the computer`);
    return row;
  };
  /** The person approves on the newest page: where the browser is sent, and the same return of another sign-in. */
  const approve = async () => {
    const page = pages.at(-1);
    if (!page) throw new Error("No sign-in page was opened for the phone");
    const consent = await fetch(page.url, { redirect: "manual" });
    const address = consent.headers.get("location");
    if (!address) throw new Error(`The stand-in sign-in answered ${consent.status}`);
    const other = new URL(address);
    other.searchParams.set("state", "from-another-sign-in");
    approved = address;
    return { address, other: other.toString() };
  };
  let approved = "";
  /** That browser's return reaches the computer itself, whatever the phone does: what it answers, or 0 for nothing. */
  const bringBack = async () => ({
    status: await fetch(approved, { redirect: "manual" }).then(
      (answer) => answer.status,
      () => 0,
    ),
  });

  const commands: Record<string, (core: Core) => Promise<unknown>> = {
    "GET integrations-state": state,
    "POST integrations-approve": approve,
    "POST integrations-bring-back": bringBack,
    // The computer runs a secret store that has no keyring yet, which the phone then makes. The phone joined
    // before, so the computer says its Secrets changed, as it does for every change of its own.
    "POST integrations-no-keyring": async (core) => {
      custody.lacks = "no-keyring";
      core.events.emit("inf:secrets:changed", {});
      return { ok: true };
    },
    // A server's secret store can take half a minute to say what it can keep, and then says it.
    "POST integrations-store-slow": async () => {
      storeSaid = new Promise((resolve) => {
        sayStore = resolve;
      });
      return { ok: true };
    },
    "POST integrations-store-answers": async () => {
      sayStore();
      return { ok: true };
    },
    // In a window on the computer, the person ends whatever sign-in waits there.
    "POST integrations-stop": async (core) => {
      await core.dispatch("inf:integrations:sign-in-cancel", []);
      return { ok: true };
    },
    // An app of the person's own returns to one fixed port, which another run on this computer may hold for a moment.
    "POST integrations-own-app-port": async () => {
      const given = Date.now() + 60_000;
      while (!(await portFree(MCP_OWN_APP_PORT))) {
        if (Date.now() > given) throw new Error(`Port ${MCP_OWN_APP_PORT} stayed taken`);
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      return { ok: true };
    },
    // The person signs out on Slack's own site, and the computer's next look hears so.
    "POST integrations-lapse": async (core) => {
      slack.signOutThere();
      const { id } = await rowNamed(core, "Slack");
      await core.dispatch("inf:integrations:check", [id]);
      return { health: (await rowNamed(core, "Slack")).health };
    },
    // In a window on the computer, the person lets Discord's reads run without asking them.
    "POST integrations-rule": async (core) => {
      const { id } = await rowNamed(core, "Discord");
      await core.dispatch("inf:integrations:group-rule", [id, "reads", true]);
      return { ok: true };
    },
  };
  return {
    /** A secret store whose keyring takes its password from a phone. */
    secrets: { custody, keyringPassword: standInKeyring(custody, "") },
    heard: (channel: string): void => {
      if (HEARD.includes(channel)) asked.push(channel);
    },
    /** Once the core runs: its pages, and the stand-in in the place of Notion's own address. */
    join: (core: Core): void => {
      stop = core.events.subscribe((channel, payload) => {
        if (channel === "inf:app:sign-in-page") pages.push(payload as (typeof pages)[number]);
      });
      const { integrations, secrets } = core.services;
      const view = secrets.view.bind(secrets);
      secrets.view = () => storeSaid.then(view);
      const add = integrations.add.bind(integrations);
      integrations.add = (kind, what, ...rest) =>
        add(
          kind,
          what && typeof what === "object" && "runs" in what && what.runs === NOTION
            ? { ...what, runs: notion.url }
            : what,
          ...rest,
        );
    },
    command: async (core: Core, asks: string): Promise<unknown> => commands[asks]?.(core),
    close: async (): Promise<void> => {
      stop();
      for (const [name, value] of before)
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      await Promise.all([notion, own, slack, x, discord].map((service) => service.close()));
    },
  };
}

const NOTION = MCP_SIGN_IN_PICKS.find(({ name }) => name === "Notion")?.runs;
