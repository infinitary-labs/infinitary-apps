import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isTailscaleDialTarget, tailscaleCallerLabel, tailscaleHostname } from "@shared/tailscale";
import { afterEach, describe, expect, it } from "vitest";
import { writeTailscaleStandIn } from "../../../tests/helpers/tailscaleStandIn";
import { resolveTailscaleBinary } from "./binary";
import { tailscaleCallerOf } from "./callerTag";
import { createClientTailscaleDialer } from "./clientDialer";
import { TailscaleService } from "./tailscaleService";

describe("built-in Tailscale helpers and service", () => {
  const dirs: string[] = [];

  afterEach(() => {
    while (dirs.length > 0) {
      const d = dirs.pop();
      if (d) rmSync(d, { recursive: true, force: true });
    }
  });

  it("normalizes computer hostnames and caller labels", () => {
    expect(tailscaleHostname("Alex's Mac Studio")).toBe("infinitary-alex-s-mac-studio");
    expect(tailscaleHostname("   ")).toBe("infinitary-computer");
    expect(tailscaleCallerLabel({ nodeName: "alex-iphone" })).toBe("alex-iphone");
    expect(tailscaleCallerLabel({ dnsName: "alex-ipad.tail1234.ts.net." })).toBe("alex-ipad");
    expect(tailscaleCallerLabel({ tailscaleIP: "100.64.0.99" })).toBe("100.64.0.99");
    expect(isTailscaleDialTarget("100.64.1.2:47623")).toBe(true);
    expect(isTailscaleDialTarget("infinitary-mac.tail1234.ts.net:47623")).toBe(true);
    expect(isTailscaleDialTarget("192.168.1.20:47623")).toBe(false);
  });

  it("honors INFINITARY_TAILSCALE_BIN only in unpackaged builds", () => {
    const dir = mkdtempSync(join(tmpdir(), "inf-ts-bin-"));
    dirs.push(dir);
    const bin = writeTailscaleStandIn(dir);
    expect(
      resolveTailscaleBinary(
        { packaged: false, resourcesDir: dir, projectRoot: dir },
        { INFINITARY_TAILSCALE_BIN: bin },
      ),
    ).toBe(bin);
    expect(
      resolveTailscaleBinary(
        { packaged: false, resourcesDir: dir, projectRoot: dir },
        { INFINITARY_TAILSCALE_BIN: "none" },
      ),
    ).toBeNull();
    expect(
      resolveTailscaleBinary(
        { packaged: true, resourcesDir: dir, projectRoot: dir },
        { INFINITARY_TAILSCALE_BIN: bin },
      ),
    ).toBeNull();
  });

  it("starts off by default, joins via stand-in, forwards caller facts, dials out, and fetches cert", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inf-ts-svc-"));
    dirs.push(dir);

    // Echo server representing a remote Tailscale peer for outgoing dial().
    const echoServer = createNetServer((sock) => {
      sock.once("data", (buf) => {
        sock.end(Buffer.concat([Buffer.from("peer:"), buf]));
      });
    });
    const echoPort = await new Promise<number>((resolve, reject) => {
      echoServer.once("error", reject);
      echoServer.listen(0, "127.0.0.1", () => {
        const addr = echoServer.address();
        if (!addr || typeof addr === "string") reject(new Error("no port"));
        else resolve(addr.port);
      });
    });

    const peerListenFile = join(dir, "peer-listen.txt");
    const triggerFile = join(dir, "signed-in.flag");
    const standIn = writeTailscaleStandIn(dir, {
      initialState: "NeedsLogin",
      signInTriggerFile: triggerFile,
      peerListenFile,
      magicDnsEnabled: false,
      httpsEnabled: true,
      dialMap: { "100.64.0.77:47623": `127.0.0.1:${echoPort}` },
    });

    let persisted = false;
    const svc = new TailscaleService({
      userDataDir: join(dir, "userdata"),
      binaryPath: standIn,
      listenPort: 47623,
      computerName: () => "Studio",
      readEnabled: () => persisted,
      writeEnabled: (v) => {
        persisted = v;
      },
    });

    try {
      expect(svc.status().enabled).toBe(false);
      expect(svc.status().state).toBe("off");
      expect(svc.targets()).toEqual([]);

      const states: string[] = [];
      svc.subscribe((st) => states.push(st.state));

      await svc.setEnabled(true);
      expect(persisted).toBe(true);

      // Wait for NeedsLogin with authUrl
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("timeout waiting for needs-login")), 5_000);
        const check = () => {
          if (svc.status().state === "needs-login" && svc.status().authUrl) {
            clearTimeout(timer);
            resolve();
          }
        };
        svc.subscribe(check);
        check();
      });

      // Trigger sign-in -> Running
      writeFileSync(triggerFile, "ok", "utf8");
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("timeout waiting for running")), 5_000);
        const check = () => {
          if (svc.status().state === "running") {
            clearTimeout(timer);
            resolve();
          }
        };
        svc.subscribe(check);
        check();
      });

      const st = svc.status();
      expect(st.account).toBe("alex@example.com");
      expect(st.dnsName).toBe("infinitary-studio.tail1234.ts.net");
      expect(st.magicDnsEnabled).toBe(false);
      expect(st.httpsEnabled).toBe(true);
      expect(svc.targets(47623)).toEqual([
        "100.64.0.42:47623",
        "infinitary-studio.tail1234.ts.net:47623",
      ]);

      // Fetch HTTPS cert for INF-9492 browser door
      const cert = await svc.getCertificate();
      expect(cert.domain).toBe("infinitary-studio.tail1234.ts.net");
      expect(cert.certPem).toContain("BEGIN CERTIFICATE");

      // Outgoing dial through stand-in dial proxy
      const dialSock = await svc.dial("100.64.0.77:47623", 5_000);
      const reply = await new Promise<string>((resolve, reject) => {
        const chunks: Buffer[] = [];
        dialSock.on("data", (c: Buffer) => chunks.push(c));
        dialSock.once("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        dialSock.once("error", reject);
        dialSock.write("ping");
      });
      expect(reply).toBe("peer:ping");

      // Incoming forwarded connection delivers caller metadata and raw bytes
      const incoming = new Promise<{ caller: string | undefined; data: string }>((resolve) => {
        svc.onIncomingSocket((sock) => {
          const caller = tailscaleCallerOf(sock)?.nodeName;
          sock.once("data", (buf) => {
            sock.end();
            resolve({ caller, data: buf.toString("utf8") });
          });
        });
      });
      const peerAddr = readFileSync(peerListenFile, "utf8").trim();
      const [pHost, pPort] = peerAddr.split(":");
      const peerConn = createConnection({ host: pHost, port: Number(pPort) });
      peerConn.once("connect", () => peerConn.end("hello-home"));
      expect(await incoming).toEqual({ caller: "alex-iphone", data: "hello-home" });

      // Turn off -> stops helper and clears targets
      await svc.setEnabled(false);
      expect(persisted).toBe(false);
      expect(svc.status().state).toBe("off");
      expect(svc.targets()).toEqual([]);
    } finally {
      await svc.close();
      echoServer.close();
    }
  });

  it("refuses forwarded sockets presenting a wrong token on the loopback channel", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inf-ts-svc-"));
    dirs.push(dir);
    const standIn = writeTailscaleStandIn(dir, { initialState: "Running" });
    const svc = new TailscaleService({
      userDataDir: dir,
      binaryPath: standIn,
      listenPort: 47623,
      computerName: () => "Home",
      readEnabled: () => false,
      writeEnabled: () => {},
    });
    let received = 0;
    svc.onIncomingSocket(() => {
      received += 1;
    });
    try {
      await svc.setEnabled(true);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("timeout waiting for running")), 5_000);
        const check = () => {
          if (svc.status().state === "running") {
            clearTimeout(timer);
            resolve();
          }
        };
        svc.subscribe(check);
        check();
      });
      const forwardServer = (
        svc as unknown as { forwardServer: { address(): { port: number } | null } | null }
      ).forwardServer;
      const port = forwardServer?.address()?.port;
      expect(port).toBeGreaterThan(0);

      const closed = await new Promise<boolean>((resolve) => {
        const s = createConnection({ host: "127.0.0.1", port: port as number });
        s.once("connect", () => {
          s.write(`${JSON.stringify({ token: "wrong-token", caller: { nodeName: "evil" } })}\n`);
        });
        s.once("close", () => resolve(true));
        s.once("error", () => resolve(true));
      });
      expect(closed).toBe(true);
      expect(received).toBe(0);
    } finally {
      await svc.close();
    }
  });

  it("dials home through a controlling/work computer's own built-in Tailscale dialer when enabled", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inf-ts-svc-"));
    dirs.push(dir);
    const echoServer = createNetServer((sock) => {
      sock.once("data", (buf) => {
        sock.end(`home:${buf.toString("utf8")}`);
      });
    });
    await new Promise<void>((resolve) => echoServer.listen(0, "127.0.0.1", resolve));
    const echoPort = (echoServer.address() as { port: number }).port;
    const standIn = writeTailscaleStandIn(dir, {
      initialState: "Running",
      dialMap: { "100.64.0.10:47623": `127.0.0.1:${echoPort}` },
    });
    const dialer = createClientTailscaleDialer({
      userDataDir: dir,
      binaryPath: standIn,
      computerName: () => "Work Mac",
      isEnabled: () => true,
    });
    try {
      const sock = await dialer.dial("100.64.0.10:47623", 5_000);
      const reply = await new Promise<string>((resolve, reject) => {
        const chunks: Buffer[] = [];
        sock.on("data", (c: Buffer) => chunks.push(c));
        sock.once("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        sock.once("error", reject);
        sock.write("from-work");
      });
      expect(reply).toBe("home:from-work");
    } finally {
      await dialer.close();
      echoServer.close();
    }
  });
});
