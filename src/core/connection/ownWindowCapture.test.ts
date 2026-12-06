import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DeviceGrant } from "@shared/devices";
import { OWN_WINDOW_WORDS, type OwnWindowAsked } from "@shared/ownWindow";
import { describe, expect, it } from "vitest";
import { encodePng } from "../../../tests/e2e/pictureFixtures";
import { AT_FIRST_LAUNCH, fakeHost } from "../../../tests/helpers/bootedCore";
import { claimedPort } from "../../../tests/helpers/claimedPort";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { claimLink } from "../devices/dial";
import { startCore } from "../index";
import { startConnection } from "./connection";
import { dialLocalDoor } from "./localDoor";

/** A local-door client holds no paired grant; the empty grant satisfies connectClient's signature. */
const LOCAL_GRANT = {} as DeviceGrant;

const liveCaptureAsks = (client: Awaited<ReturnType<typeof connectClient>>): OwnWindowAsked[] =>
  client.lives
    .filter((entry) => entry.channel === "inf:own-window:ask")
    .map((entry) => entry.payload as OwnWindowAsked);

/**
 * Real-wire verification of `own-window-capture-panel.md`:
 * `capture-panel` travels as an unnumbered `live` frame exclusively to the
 * registered capable local desktop (never journaled or broadcast to paired
 * views, older local clients, or other local connections), and only that
 * registered connection's `inf:own-window:answer` is accepted.
 */
describe("split-process capture_panel over the real wire", () => {
  it("targets only the registered capable local desktop, never broadcasts or journals, and rejects answers from other clients", async () => {
    const dir = scratchDir("infinitary-own-window-wire-");
    const door = join(dir, "local-door");
    const port = await claimedPort();
    const core = await startCore(fakeHost(dir).host, { startedByCommand: true });
    const connection = startConnection({
      dispatch: core.dispatch,
      events: core.events,
      devices: core.services.devices,
      localDoor: door,
      port,
      onProblem: () => {},
    });
    const clients: Awaited<ReturnType<typeof connectClient>>[] = [];
    try {
      await connection.settled();
      const panelDir = join(core.paths.personalWorkspaceDir, "wire-clock");
      mkdirSync(panelDir, { recursive: true });
      writeFileSync(
        join(panelDir, "manifest.json"),
        JSON.stringify({ api: 2, title: "Wire clock" }, null, 2),
        "utf8",
      );
      writeFileSync(
        join(panelDir, "panel.tsx"),
        "export default function WireClock() { return <div>Wire</div>; }\n",
        "utf8",
      );
      await core.services.personal.refresh();

      // Connect a paired remote view alongside three local-door clients.
      const { link } = await core.dispatch("inf:devices:invite", [
        { kind: "mac", at: `127.0.0.1:${port}` },
      ]);
      await connection.settled();
      const pairedGrant = await claimLink(link, { ...AT_FIRST_LAUNCH, name: "Studio" });
      const pairedView = await connectClient(pairedGrant, {
        changes: ["own-window-capture-panel"],
      });
      const registeredDesktop = await connectClient(LOCAL_GRANT, {
        open: () => dialLocalDoor(door),
        as: "view",
        changes: ["own-window-capture-panel"],
      });
      const otherLocal = await connectClient(LOCAL_GRANT, {
        open: () => dialLocalDoor(door),
        as: "view",
        changes: ["own-window-capture-panel"],
      });
      const olderLocal = await connectClient(LOCAL_GRANT, {
        open: () => dialLocalDoor(door),
        as: "view",
        changes: [],
      });
      clients.push(pairedView, registeredDesktop, otherLocal, olderLocal);

      await registeredDesktop.invoke("inf:own-window:here", []);
      // `inf:own-window:here` refreshes `start-at-login` once on the legacy broadcast path;
      // wait for it before snapshotting `seqBefore` so we measure only the capture exchange below.
      await pairedView.push(
        (push) =>
          push.channel === "inf:own-window:ask" &&
          (push.payload as OwnWindowAsked).ask.kind === "start-at-login",
      );

      const darkPng = encodePng(24, 12, () => [12, 16, 28]);
      const lightPng = encodePng(24, 12, () => [238, 241, 247]);
      const seqBefore = pairedView.cursor().seq;

      const capturePromise = core.services.personal.capture("wire-clock", "t-wire");
      await expect
        .poll(() => liveCaptureAsks(registeredDesktop).length, { timeout: 5_000 })
        .toBe(1);
      const darkAsk = liveCaptureAsks(registeredDesktop)[0] as OwnWindowAsked;
      expect(darkAsk.ask).toEqual({
        kind: "capture-panel",
        panelId: "wire-clock",
        theme: "dark",
      });

      // Forged answers from another local connection (wrong viewer) or a paired view (reach: home) do not resolve it.
      await otherLocal.invoke("inf:own-window:answer", [
        darkAsk.id,
        { kind: "capture-panel", result: { kind: "not-on-screen" } },
      ]);
      await expect(
        pairedView.invoke("inf:own-window:answer", [
          darkAsk.id,
          { kind: "capture-panel", result: { kind: "not-on-screen" } },
        ]),
      ).rejects.toThrow();

      // Only the registered local desktop's answer completes the dark capture, then light follows.
      await registeredDesktop.invoke("inf:own-window:answer", [
        darkAsk.id,
        {
          kind: "capture-panel",
          result: {
            kind: "captured",
            data: darkPng.toString("base64"),
            width: 24,
            height: 12,
          },
        },
      ]);
      await expect
        .poll(() => liveCaptureAsks(registeredDesktop).length, { timeout: 5_000 })
        .toBe(2);
      const lightAsk = liveCaptureAsks(registeredDesktop)[1] as OwnWindowAsked;
      expect(lightAsk.ask).toEqual({
        kind: "capture-panel",
        panelId: "wire-clock",
        theme: "light",
      });
      await registeredDesktop.invoke("inf:own-window:answer", [
        lightAsk.id,
        {
          kind: "capture-panel",
          result: {
            kind: "captured",
            data: lightPng.toString("base64"),
            width: 24,
            height: 12,
          },
        },
      ]);

      const captured = await capturePromise;
      expect(captured.ok).toBe(true);
      if (!captured.ok) throw new Error("expected wire capture to succeed");
      expect(readFileSync(captured.images[0]?.path ?? "").equals(darkPng)).toBe(true);
      expect(readFileSync(captured.images[1]?.path ?? "").equals(lightPng)).toBe(true);

      // Flush a journaled event on the paired view so any accidental broadcast would have arrived first.
      core.events.emit("inf:presence:dock", { showInDock: false });
      await pairedView.push((push) => push.channel === "inf:presence:dock");

      // Neither the paired view, the second local client, nor the older local client ever saw a capture ask.
      const isCaptureAsk = (entry: { channel: string; payload: unknown }) =>
        entry.channel === "inf:own-window:ask" &&
        (entry.payload as OwnWindowAsked).ask.kind === "capture-panel";
      for (const bystander of [pairedView, otherLocal, olderLocal]) {
        expect(bystander.lives.filter(isCaptureAsk)).toEqual([]);
        expect(bystander.pushes.filter(isCaptureAsk)).toEqual([]);
      }
      // Capture asks were never journaled: only the dock push incremented seq.
      expect(pairedView.cursor().seq).toBe(seqBefore + 1);
      expect(registeredDesktop.pushes.filter(isCaptureAsk)).toEqual([]);

      // When an older local client without `own-window-capture-panel` registers, core refuses cleanly and sends nothing.
      await olderLocal.invoke("inf:own-window:here", []);
      expect(await core.services.personal.capture("wire-clock", "t-older-wire")).toEqual({
        ok: false,
        id: "wire-clock",
        reason: OWN_WINDOW_WORDS.captureUnsupported,
      });
      expect(liveCaptureAsks(olderLocal)).toEqual([]);
      expect(liveCaptureAsks(registeredDesktop)).toHaveLength(2);
    } finally {
      await Promise.all(clients.map((client) => client.close()));
      await connection.close();
      await core.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
