import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { ACTIONS } from "../../../../shared/actions";
import { MCP_OWN_APP_PORT } from "../../../../shared/integrations";
import { IntegrationSettingsStore, IntegrationsService } from "../../index";
import {
  checkSignInAddress,
  guardedMcpFetch,
  holdMcpDestination,
  readMcpDestination,
} from "./guardedFetch";
import { signInToServer } from "./signIn";

const resolveTo =
  (answers: Record<string, readonly string[]>) =>
  async (hostname: string): Promise<readonly string[]> => {
    const found = answers[hostname];
    if (!found) throw new Error(`unexpected lookup ${hostname}`);
    return found;
  };

describe("MCP private-network plain HTTP destination guard", () => {
  it("keeps holdMcpDestination local-only by default and allows private ranges only when opted in", () => {
    for (const address of [
      "http://10.0.0.5:8080/mcp",
      "http://172.16.4.2/mcp",
      "http://192.168.1.50:3000/mcp",
      "http://100.64.0.10/mcp",
      "http://[fd00::1]:8080/mcp",
      "http://[fc00::1]/mcp",
    ]) {
      expect(() => holdMcpDestination(address, "private")).toThrow(
        "Plain http is only for a server on this computer: use the server's https address.",
      );
      expect(holdMcpDestination(address, "private", { allowPrivateHttp: true })).toMatchObject({
        mode: "private",
      });
    }

    expect(holdMcpDestination("http://127.0.0.1:8080/mcp", "local")).toMatchObject({
      mode: "local",
    });
    expect(
      holdMcpDestination("https://example.com/mcp", "public", { allowPrivateHttp: false }),
    ).toMatchObject({ mode: "public" });
  });

  it("refuses public addresses over plain HTTP even with allowPrivateHttp opted in", () => {
    expect(() =>
      holdMcpDestination("http://93.184.215.14/mcp", "public", { allowPrivateHttp: true }),
    ).toThrow(
      "Plain http is only for a server on this computer or a private network: use the server's https address.",
    );
  });

  it("classifies private IPv4, CGNAT, and IPv6 ULA addresses via DNS and literal hosts", async () => {
    const resolve = resolveTo({
      "nas.corp.internal": ["10.12.34.56"],
      "ci.office.internal": ["172.20.1.9"],
      "wiki.home.arpa": ["192.168.50.10"],
      "tailscale.ts.net": ["100.100.10.2"],
      "ula.office.internal": ["fd12:3456:789a::1"],
      "loopback.local": ["127.0.0.1"],
    });

    await expect(readMcpDestination("http://nas.corp.internal:8080/mcp", resolve)).rejects.toThrow(
      "Plain http is only for a server on this computer: use the server's https address.",
    );

    for (const [address, hostname] of [
      ["http://nas.corp.internal:8080/mcp", "nas.corp.internal"],
      ["http://ci.office.internal/mcp", "ci.office.internal"],
      ["http://wiki.home.arpa/mcp", "wiki.home.arpa"],
      ["http://tailscale.ts.net/mcp", "tailscale.ts.net"],
      ["http://ula.office.internal/mcp", "ula.office.internal"],
      ["http://10.0.0.5:8080/mcp", "10.0.0.5"],
      ["http://172.16.0.1/mcp", "172.16.0.1"],
      ["http://192.168.1.50/mcp", "192.168.1.50"],
      ["http://100.64.0.1/mcp", "100.64.0.1"],
      ["http://[fd00::1]:8080/mcp", "fd00::1"],
    ] as const) {
      await expect(
        readMcpDestination(address, resolve, { allowPrivateHttp: true }),
      ).resolves.toMatchObject({ mode: "private", hostname });
    }

    await expect(
      readMcpDestination("http://loopback.local/mcp", resolve, { allowPrivateHttp: true }),
    ).resolves.toMatchObject({ mode: "local", hostname: "loopback.local" });
  });

  it("rejects forbidden, metadata, mixed-class, and public plain HTTP DNS answers", async () => {
    const resolve = resolveTo({
      "mixed-pub.internal": ["10.0.0.5", "93.184.215.14"],
      "mixed-local.internal": ["192.168.1.50", "127.0.0.1"],
      "metadata.internal": ["169.254.169.254"],
      "pub.example.com": ["93.184.215.14"],
    });

    await expect(
      readMcpDestination("http://169.254.169.254/latest", resolve, { allowPrivateHttp: true }),
    ).rejects.toThrow("points somewhere Infinitary does not connect to.");

    await expect(
      readMcpDestination("http://0.0.0.0/mcp", resolve, { allowPrivateHttp: true }),
    ).rejects.toThrow("points somewhere Infinitary does not connect to.");

    await expect(
      readMcpDestination("http://metadata.internal/mcp", resolve, { allowPrivateHttp: true }),
    ).rejects.toThrow("points somewhere Infinitary does not connect to.");

    await expect(
      readMcpDestination("http://mixed-pub.internal/mcp", resolve, { allowPrivateHttp: true }),
    ).rejects.toThrow("points somewhere Infinitary does not connect to.");

    await expect(
      readMcpDestination("http://mixed-local.internal/mcp", resolve, { allowPrivateHttp: true }),
    ).rejects.toThrow("points somewhere Infinitary does not connect to.");

    await expect(
      readMcpDestination("http://pub.example.com/mcp", resolve, { allowPrivateHttp: true }),
    ).rejects.toThrow(
      "Plain http is only for a server on this computer or a private network: use the server's https address.",
    );
  });

  it("refuses DNS rebinding and cross-origin URLs on guarded private HTTP destinations", async () => {
    const destination = holdMcpDestination("http://mcp.corp.internal:8080/mcp", "private", {
      allowPrivateHttp: true,
    });
    let currentAnswers: readonly string[] = ["10.0.0.5"];
    const fetchFn = guardedMcpFetch(destination, async () => currentAnswers);

    await expect(fetchFn("http://other.corp.internal:8080/mcp")).rejects.toThrow(
      "sent the request to another address",
    );

    for (const rebound of [["93.184.215.14"], ["127.0.0.1"], ["10.0.0.5", "93.184.215.14"]]) {
      currentAnswers = rebound;
      await expect(fetchFn("http://mcp.corp.internal:8080/mcp")).rejects.toThrow(
        "now points somewhere other than when it was added; remove it and add it again.",
      );
    }
  });
});

describe("MCP OAuth and action rules under private-network plain HTTP", () => {
  it("still refuses plain HTTP OAuth endpoints on private networks before opening the browser", async () => {
    const resolve = resolveTo({ "auth.corp.internal": ["10.0.0.5"] });

    await expect(
      checkSignInAddress(new URL("http://auth.corp.internal/authorize"), "private", resolve),
    ).rejects.toThrow(
      "The server's sign-in is at auth.corp.internal over plain http, which Infinitary does not use. It needs https.",
    );

    await expect(
      checkSignInAddress(new URL("https://auth.corp.internal/authorize"), "private", resolve),
    ).resolves.toEqual(["10.0.0.5"]);

    const open = vi.fn();
    await expect(
      signInToServer({
        name: "Office OAuth",
        server: "http://auth.corp.internal/mcp",
        network: "private",
        challenge: {
          resourceMetadataUrl: new URL(
            "http://auth.corp.internal/.well-known/oauth-protected-resource",
          ),
        },
        open,
        signal: new AbortController().signal,
        now: () => Date.now(),
        resolve,
        appPort: MCP_OWN_APP_PORT,
      }),
    ).rejects.toThrow(
      "Office OAuth is at auth.corp.internal over plain http, and a sign-in needs https outside this computer.",
    );
    expect(open).not.toHaveBeenCalled();
  });

  // A plain http server whose challenge names https documents
  // would otherwise sign in and then carry its key over plain http.
  it("refuses a plain http private server's sign-in even when its challenge names https documents", async () => {
    const lookups: string[] = [];
    const open = vi.fn();
    await expect(
      signInToServer({
        name: "Office Wiki",
        server: "http://10.0.0.5:8080/mcp",
        network: "private",
        challenge: {
          resourceMetadataUrl: new URL(
            "https://auth.corp.internal/.well-known/oauth-protected-resource",
          ),
        },
        open,
        signal: new AbortController().signal,
        now: () => Date.now(),
        resolve: async (hostname) => {
          lookups.push(hostname);
          return ["10.0.0.6"];
        },
        appPort: MCP_OWN_APP_PORT,
      }),
    ).rejects.toThrow(
      "Office Wiki is at 10.0.0.5 over plain http, and a sign-in needs https outside this computer.",
    );
    expect(lookups).toEqual([]);
    expect(open).not.toHaveBeenCalled();
  });

  it("refuses integration-add browser OAuth offers for plain http private MCP addresses", () => {
    const root = scratchDir("mcp-action-offer-");
    const service = new IntegrationsService({
      bindings: [],
      store: new IntegrationSettingsStore(root),
      asks: {
        keep: () => {},
        take: () => ({ refused: "not used" }),
        record: () => {},
      },
    });
    const offer = ACTIONS["integration-add"].offer;
    expect(offer).toBeDefined();
    expect(() =>
      offer!({ kind: "mcp", name: "Office", runs: "http://192.168.1.50/mcp" }, service.view(), {
        platform: process.platform,
      }),
    ).toThrow(/Only an MCP server at an https address signs in/);
  });
});
