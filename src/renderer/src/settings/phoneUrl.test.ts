import vm from "node:vm";
import type { IntegrationView } from "@shared/integrations";
import { SLACK_MCP_ADDRESS, SLACK_NAME } from "@shared/slack";
import { X_MCP_ADDRESS, X_NAME } from "@shared/x";
import { describe, expect, it } from "vitest";
import { phoneFile } from "../../../../tests/helpers/phoneFiles";
import {
  connectionPage,
  connectionsPage,
  type PhoneConnectionEvent,
  type PhoneConnectionFacts,
} from "./phoneIntegrations";
import type { PhoneSignInOutput } from "./phoneSignIn";
import { PhoneUrl } from "./phoneUrl";

const LINKS = [
  "https://auth.openai.com/codex/device",
  "https://claude.ai/oauth/authorize?code=true&redirect_uri=https%3A%2F%2Fclaude.ai%2Fcode#top",
  "https://auth.openai.com/authorize?a=1&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fback&a=2",
  "https://site.test?words=one+two&empty=&bare&=unnamed&&odd=%zz",
  "  HTTPS://Company.GHE.com:443/Path ",
  "http://127.0.0.1:8080?x=1",
  "http://site.test:80/",
  "https://site.test:0443",
  "https://person:word@site.test/",
  "https://not an address",
  "https://",
  "https:///",
  "https://site.test:99999/",
  "https://a@b@site.test:x/",
  "company.ghe.com",
  "",
];

function parts(Kind: typeof URL | typeof PhoneUrl, link: string) {
  if (!Kind.canParse(link)) return null;
  const url = new Kind(link);
  const { protocol, username, password, hostname, host, searchParams } = url;
  const { pathname, search, hash, href } = url;
  return {
    ...{ protocol, username, password, hostname, host, pathname, search, hash, href },
    values: [...searchParams.values()],
    back: searchParams.get("redirect_uri"),
  };
}

/** The script as a phone runs it, with no page and no `URL`. */
function engine(): (name: string, input: string) => string {
  const bare = vm.createContext({});
  vm.runInContext(phoneFile("ios/Infinitary/InfinitaryApp/SettingsWords.generated.js"), bare);
  return vm.runInContext("PhoneSettingsWords.page", bare);
}

describe("an address in the phone's settings script", () => {
  it.each(LINKS)("reads %j as a browser does", (link) => {
    expect(parts(PhoneUrl, link)).toEqual(parts(URL, link));
  });

  it.each(LINKS.filter((link) => URL.canParse(link)))(
    "writes %j's query as a browser does",
    (link) => {
      const write = (url: URL | PhoneUrl) => {
        url.searchParams.set("a", "1");
        url.searchParams.set("words", `{"said":"it's ~50% (so far)!"} + é*`);
        return [url.href, url.search, [...url.searchParams.values()]];
      };
      expect(write(new PhoneUrl(link))).toEqual(write(new URL(link)));
    },
  );

  it("draws every integration's steps as a browser would, in an engine with no URL of its own", () => {
    const page = engine();
    const mcp = (id: string, name: string, runs: string) =>
      ({
        ...{ id, kind: "mcp", name, runs, account: null, health: "needs_reauth" },
        ...{ paused: false, signIn: true, actions: [] },
      }) as unknown as IntegrationView;
    const integrations = [
      mcp("slack", SLACK_NAME, SLACK_MCP_ADDRESS),
      mcp("x", X_NAME, X_MCP_ADDRESS),
      mcp("notes", "Notes", "https://notes.test/mcp"),
    ];
    const facts: PhoneConnectionFacts = {
      ...{ home: "harbor", takes: true, canChange: true, reached: true, store: "ready" },
      view: { integrations, addable: [] },
    };
    const { adds } = connectionsPage({ facts });
    expect(adds.map(({ what }) => what)).toEqual(expect.arrayContaining(["notion", "slack", "x"]));
    const events: PhoneConnectionEvent[] = [
      ...adds.map(({ what }) => ({ type: "add" as const, what, fresh: "n1" })),
      ...integrations.map(({ id }) => ({ type: "open" as const, id, fresh: "n1" })),
    ];
    for (const event of events) {
      const there = JSON.parse(page("connection", JSON.stringify({ state: null, event, facts })));
      const here = connectionPage({ state: null, event, facts });
      expect(there, JSON.stringify(event)).toEqual(JSON.parse(JSON.stringify(here)));
      expect(there.step).not.toBeNull();
    }
  });

  it("names the site a sign-in waits for, in an engine with no URL of its own", () => {
    const page = engine();
    const facts = {
      ...{ home: "harbor", takes: true, canChange: true, reached: true },
      ...{ accounts: [], devices: [] },
      providers: [
        ["openai-codex", "Codex"],
        ["github-copilot", "GitHub Copilot"],
      ].map(([id, label]) => ({ id, label, tier: "subscription", authTypes: ["oauth"] })),
    };
    let out: PhoneSignInOutput = { state: { at: "closed", cancels: [] }, step: null, effects: [] };
    let names = 0;
    const happen = (event: object) => {
      names += 1;
      const input = { state: out.state, event: { ...event, fresh: `n${names}` }, facts };
      out = JSON.parse(page("signIn", JSON.stringify(input))) as PhoneSignInOutput;
    };
    const agree = () => {
      const ask = out.effects.find((effect) => effect.do === "confirm");
      happen({ type: "confirmed", id: ask?.id, answer: "yes" });
    };

    happen({ type: "connect", providerId: "openai-codex" });
    agree();
    const { signInId, providerId } = out.state;
    const link = "https://auth.openai.com/codex/device";
    const code = { userCode: "WDJB-MJHT" };
    happen({ type: "flow", flow: { signInId, providerId, step: 1, link, code } });
    expect(out.step?.waiting).toBe("Waiting for openai.com...");

    out = { state: { at: "closed", cancels: [] }, step: null, effects: [] };
    happen({ type: "connect", providerId: "github-copilot" });
    happen({ type: "press", id: "enterprise" });
    happen({ type: "typed", value: "https://acme.ghe.com/" });
    agree();
    expect(out.effects).toContainEqual(
      expect.objectContaining({
        args: [
          "github-copilot",
          "oauth",
          expect.objectContaining({ enterpriseHost: "acme.ghe.com" }),
        ],
      }),
    );
  });
});
