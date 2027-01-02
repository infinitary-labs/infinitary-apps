import { rmSync } from "node:fs";
import { PROTOCOL_VERSION } from "@shared/protocolVersion";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  AT_FIRST_LAUNCH,
  fakeHost,
  serveConnection,
  waitFor,
} from "../../tests/helpers/bootedCore";
import { type ConnectionClient, connectClient } from "../../tests/helpers/connectionClient";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import type { startConnection } from "./connection/connection";
import { claimLink } from "./devices/dial";
import { type Core, startCore } from "./index";

vi.mock("./utilityQos", async (importOriginal) =>
  (await import("../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

/**
 * Outside request #3449's approved plan, part 1 (docs/composer.md, "Words
 * spoken on a phone"): a paired phone's recording is written by the computer
 * where the first mate lives, over the real connection; only the speech
 * helper and the model's download are stand-ins.
 */
describe("the first mate's computer writes words spoken on a phone", () => {
  let userDataDir: string;
  let core: Core;
  let connection: ReturnType<typeof startConnection>;
  let phone: ConnectionClient;
  let grant: Awaited<ReturnType<typeof claimLink>>;
  let at: string;
  let ready = false;
  let finishDownload = () => {};
  let downloads = 0;
  let refused = false;
  let warmed = 0;
  const heard: number[] = [];

  /** A piece the stand-in helper hears as its number. */
  const pcm = (piece: number) =>
    Buffer.from(new Int16Array(1600).fill((piece + 1) * 1000).buffer).toString("base64");
  const piece = (number: number) =>
    phone.invoke("inf:phone-dictation:piece", [{ pcm: pcm(number) }]);
  const pair = async (name: string) => {
    const { link } = await core.dispatch("inf:devices:invite", [{ kind: "mac", at }]);
    await connection.settled();
    return claimLink(link, { ...AT_FIRST_LAUNCH, name });
  };

  beforeAll(async () => {
    userDataDir = scratchDir("infinitary-core-phone-dictation-");
    process.env.PI_OFFLINE = "1";
    const { host } = fakeHost(userDataDir);
    core = await startCore({
      ...host,
      voice: {
        modelReady: async () => ready,
        ensureModel: async (progress) => {
          if (refused) throw new Error("The disk is full.");
          downloads++;
          progress({ file: "model", fileIndex: 0, fileCount: 1, fraction: 0.5 });
          await new Promise<void>((done) => {
            finishDownload = done;
          });
          ready = true;
        },
        helper: {
          place: async () => "helper",
          warmUp: async () => {
            warmed++;
          },
          transcribe: async (sound) => {
            const number = Math.round((sound[0] ?? 0) * 32.768) - 1;
            heard.push(number);
            return ` piece ${number} `;
          },
        },
      },
    });
    ({ connection, at } = await serveConnection(core));
    grant = await pair("Pixel");
    phone = await connectClient(grant, { system: { system: "android" } });
  }, 60_000);

  afterAll(async () => {
    await connection?.close();
    await core?.dispose();
    rmSync(userDataDir, { recursive: true, force: true });
  });

  it("keeps why a download a phone asked for failed in this computer's log, and answers the phone", async () => {
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    refused = true;
    try {
      expect(await piece(0)).toEqual({ state: "failed", why: "download" });
      expect(log).toHaveBeenCalledWith(expect.stringContaining("The disk is full."));
    } finally {
      refused = false;
      log.mockRestore();
    }
  });

  it("downloads the model on the first use, then answers each piece with its words, one sent again too", async () => {
    expect(await phone.invoke("inf:phone-dictation:get", [])).toEqual({
      offered: true,
      model: { ready: false },
    });
    const first = piece(0);
    expect((await phone.push((push) => push.channel === "inf:phone-dictation")).payload).toEqual({
      offered: true,
      model: { ready: false, fraction: 0.5 },
    });
    await waitFor(() => downloads === 1);
    finishDownload();
    expect(await first).toEqual({ state: "words", words: "piece 0" });
    expect(await piece(1)).toEqual({ state: "words", words: "piece 1" });
    expect(heard).toEqual([0, 1]);

    await phone.close();
    phone = await connectClient(grant, { system: { system: "android" } });
    expect(await piece(1)).toEqual({ state: "words", words: "piece 1" });
    expect(await phone.invoke("inf:phone-dictation:get", [])).toEqual({
      offered: true,
      model: { ready: true },
    });
  });

  it("gets the speech helper ready when the phone's microphone opens, before any sound", async () => {
    const before = heard.length;
    expect(await phone.invoke("inf:phone-dictation:start", [])).toEqual({
      offered: true,
      model: { ready: true },
    });
    await waitFor(() => warmed === 1);
    expect(heard).toHaveLength(before);
  });

  it("writes nothing with this computer's Dictation off, and says so", async () => {
    await core.dispatch("inf:settings:dictation:set", [{ enabled: false, key: "AltRight" }]);
    await phone.push(
      (push) =>
        push.channel === "inf:phone-dictation" && (push.payload as { why?: string }).why === "off",
    );
    expect(await piece(0)).toEqual({ state: "failed", why: "off" });
    await core.dispatch("inf:settings:dictation:set", [{ enabled: true, key: "AltRight" }]);
    expect(await piece(0)).toEqual({ state: "words", words: "piece 0" });
  });

  it("answers only a paired phone that may change things", async () => {
    const before = heard.length;
    const ask = { pcm: pcm(0) };
    await expect(core.dispatch("inf:phone-dictation:piece", [ask])).rejects.toThrow(
      "Only a paired phone",
    );
    const mac = await connectClient(await pair("Studio Mac"), { system: { system: "macos" } });
    await expect(mac.invoke("inf:phone-dictation:piece", [ask])).rejects.toThrow(
      "Only a paired phone",
    );
    await expect(mac.invoke("inf:phone-dictation:start", [])).rejects.toThrow(
      "Only a paired phone",
    );
    expect(await mac.invoke("inf:phone-dictation:get", [])).toMatchObject({ offered: true });
    const major = Number(PROTOCOL_VERSION.split(".")[0]);
    const newer = await connectClient(grant, {
      system: { system: "android" },
      protocolVersion: `${major + 1}.0.0`,
      viewFloor: major + 1,
    });
    await expect(newer.invoke("inf:phone-dictation:piece", [ask])).rejects.toThrow("only reads");
    expect(heard).toHaveLength(before);
  });
});
