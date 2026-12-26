import { createServer } from "node:net";
import type { NetworkInterfaceInfo } from "node:os";
import { PROTOCOL_VERSION } from "@shared/ipc";
import { expect, it, vi } from "vitest";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { answersAt, home } from "../../../tests/helpers/connectionHome";
import { scratchDir } from "../../../tests/helpers/scratchDirs";

// The captain's ask: when this Mac gains or loses an address, keep the links
// that came in on an address that stays. A virtual machine's start adds a
// bridge address, as macOS's bridge100 does (192.168.64.1 is its first).
// No test computer holds that address, so listening there fails, and a device
// that came in on loopback must stay connected through it.
const bridge: NetworkInterfaceInfo = {
  address: "192.168.64.1",
  netmask: "255.255.255.0",
  family: "IPv4",
  mac: "be:d0:74:3a:91:64",
  internal: false,
  cidr: "192.168.64.1/24",
};
const shown = vi.hoisted(() => ({ bridge: false }));
vi.mock("node:os", async (original) => {
  const os = await original<typeof import("node:os")>();
  const networkInterfaces = () => ({
    ...os.networkInterfaces(),
    ...(shown.bridge ? { bridge100: [bridge] } : {}),
  });
  return { ...os, networkInterfaces, default: { ...os, networkInterfaces } };
});

it("keeps a device that came in on loopback while an address comes and goes", async () => {
  const problems: string[] = [];
  const at = await home({
    address: () => ["127.0.0.1", ...(shown.bridge ? [bridge.address] : [])],
    localDoor: scratchDir("keep-links-local-"),
    onProblem: (text) => problems.push(text),
  });
  const device = await connectClient(await at.join());
  let closed = false;
  void device.closed.then(() => {
    closed = true;
  });

  shown.bridge = true;
  at.link();
  await at.connection.settled();
  expect(problems.some((problem) => problem.startsWith("could not listen"))).toBe(true);
  expect(await device.invoke("inf:app:healthcheck", [])).toMatchObject({
    protocolVersion: PROTOCOL_VERSION,
  });

  shown.bridge = false;
  at.link();
  await at.connection.settled();
  expect(at.connection.listening()).toEqual([`127.0.0.1:${at.port}`]);
  expect(await device.invoke("inf:app:healthcheck", [])).toMatchObject({
    protocolVersion: PROTOCOL_VERSION,
  });
  expect(closed).toBe(false);
});

// Issue 1357: an address that cannot be listened on takes no other with it,
// and one that frees up is listened on with no change to what is paired.
it("listens on loopback beside an address it cannot listen on, and again once a busy loopback frees", async () => {
  const problems: string[] = [];
  const at = await home({
    address: () => ["127.0.0.1", bridge.address],
    localDoor: scratchDir("busy-port-local-"),
    onProblem: (text) => problems.push(text),
    bindRetryMs: [20],
  });
  const busy = createServer();
  await new Promise<void>((resolve) => busy.listen(at.port, "127.0.0.1", resolve));
  shown.bridge = true;
  try {
    at.link();
    await at.connection.settled();
    expect(at.connection.listening()).toEqual([]);
    await new Promise((resolve) => busy.close(resolve));
    await expect.poll(() => at.connection.listening()).toEqual([`127.0.0.1:${at.port}`]);
    expect(await answersAt(at.port)).toBe(true);
    expect(problems.filter((problem) => problem.includes("EADDRINUSE"))).toHaveLength(1);
  } finally {
    shown.bridge = false;
    if (busy.listening) busy.close();
  }
});
