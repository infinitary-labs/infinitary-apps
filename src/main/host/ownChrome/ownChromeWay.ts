import { spawn } from "node:child_process";
import { createHash, webcrypto } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { writePrivate } from "@core/devices/identity";
import { appLauncher } from "@core/helper/launcher";
import { type HostOwnChrome, HostOwnChromeRefused, type HostOwnChromeWay } from "@core/host";
import { hostEnv } from "@core/hostEnv";
import { settingFrom } from "@shared/envSettings";
import { type Identity, identityOf, newIdentityKeys } from "@shared/ownChrome/channel";
import { STORE_LISTED, STORE_PAGE } from "@shared/ownChrome/wire";
import { findChrome, ownBrowserArguments } from "../chrome/findChrome";
import type { PageClipboard } from "../pageProtocol";
import { createOwnChrome, type OwnChromeEngine } from "./ownChrome";
import { personsChrome } from "./personsChrome";
import { listening, type RelayRegistration, register, unregister } from "./registration";

/**
 * This computer's way to the person's own Chrome (docs/task-browser.md, "The
 * person's own Chrome"): nothing of it exists until the owner of their choice
 * (`src/core/browser/ownChromeHere.ts`) starts it, and turning the setting off
 * leaves nothing for Chrome to find. It starts Chrome only as that owner asks,
 * on the person's own click.
 */

/** The longest path every system here takes for a socket, in bytes. */
const SOCKET_BYTES = 100;

export type OwnChromeWayOptions = {
  /** The app's own folder for the launcher, its key and the socket. */
  folder: string;
  packaged: boolean;
  platform: NodeJS.Platform;
  /** The checkout's folder, which an unpackaged run loads. */
  appDir: string;
  clipboard: PageClipboard;
  claims: (url: string) => boolean;
  log: (line: string) => void;
};

export function ownChromeWay(options: OwnChromeWayOptions): HostOwnChrome {
  const { folder, packaged, platform } = options;
  // A source build's journeys name a Chrome of their own and a home for it; a packaged app reads neither.
  const standIn = (name: string) => (packaged ? undefined : settingFrom(process.env, name)?.trim());
  const program = standIn("OWN_CHROME_PROGRAM") || undefined;
  const home = standIn("OWN_CHROME_HOME") || undefined;
  const chrome = personsChrome({
    platform,
    home: home ?? homedir(),
    env: home
      ? { ...hostEnv(), LOCALAPPDATA: home, CHROME_CONFIG_HOME: "", XDG_CONFIG_HOME: "" }
      : hostEnv(),
  });
  const executable = () => program ?? findChrome(platform, process.env, homedir());
  const socket = socketAt(folder, platform);

  let engine: OwnChromeEngine | undefined;
  let asked: Parameters<HostOwnChromeWay["start"]>[0] | undefined;

  const registration = (): RelayRegistration => {
    const { executable: start, args } = appLauncher({
      packaged,
      platform,
      execPath: process.execPath,
      appDir: options.appDir,
      resourcesDir: process.resourcesPath,
      env: process.env,
      program: true,
    });
    return {
      platform,
      folder,
      manifests: chrome.manifests,
      program: start,
      words: [...args, "chrome-relay", socket],
      ...(chrome.setKey ? { setKey: chrome.setKey } : {}),
    };
  };

  /** Starts the person's Chrome, or hands an address to the one that runs. */
  const startChrome = (url?: string): Promise<void> => {
    const found = executable();
    // i18n-exempt: a log line; the owner says it in the catalog's words
    if (!found) return Promise.reject(new Error("there is no Google Chrome here"));
    const [command, args] =
      platform === "darwin" && !program
        ? ["/usr/bin/open", ownBrowserArguments(found, url)]
        : [found, url ? [url] : []];
    return new Promise((resolve, reject) => {
      const child = spawn(command, args, { env: hostEnv(), stdio: "ignore", detached: true });
      child.once("error", reject);
      child.once("spawn", () => {
        child.unref();
        resolve();
      });
    });
  };

  const way: HostOwnChromeWay = {
    cannot: () => {
      if (!executable()) return "no-chrome";
      return STORE_LISTED || program ? undefined : "not-listed";
    },
    start: async (by) => {
      asked = by;
      if (engine) return;
      const made = createOwnChrome({
        socket,
        platform,
        identity: () => appIdentity(join(folder, "app-key.json")),
        trusts: (key) => asked?.trusts(key) ?? false,
        uses: (key) => asked?.uses(key) ?? false,
        chromeRuns: chrome.runs,
        clipboard: options.clipboard,
        claims: options.claims,
        onChange: () => asked?.onChange(),
        onRemoved: (tasks) => asked?.onRemoved(tasks),
        log: options.log,
      });
      await made.listen();
      try {
        const how = registration();
        await register(how);
        await listening(how, true);
      } catch (error) {
        await made.close();
        throw error;
      }
      engine = made;
    },
    stop: async ({ remove }) => {
      const ending = engine;
      engine = undefined;
      const removed = remove && ending ? await ending.removeExtension() : false;
      const how = registration();
      if (remove) await unregister(how);
      else if (ending) await listening(how, false);
      await ending?.close();
      return removed;
    },
    remove: async (key) => {
      await engine?.removeExtension(key);
    },
    showStore: () => startChrome(STORE_PAGE),
    openChrome: () => startChrome(),
  };

  return {
    ready: () => engine?.ready() ?? false,
    gap: async () => (engine ? engine.gap() : (await chrome.runs()) ? "no-extension" : "closed"),
    open: (input) =>
      engine ? engine.open(input) : Promise.reject(new HostOwnChromeRefused("closed")),
    joined: () => engine?.joined?.() ?? [],
    version: () => engine?.version?.(),
    way,
  };
}

function socketAt(folder: string, platform: NodeJS.Platform): string {
  const own = createHash("sha256").update(folder).digest("hex").slice(0, 16);
  if (platform === "win32") return `\\\\.\\pipe\\infinitary-own-chrome-${own}`;
  const inFolder = join(folder, "relay", "socket");
  return Buffer.byteLength(inFolder) <= SOCKET_BYTES
    ? inFolder
    : join("/tmp", `infinitary-own-chrome-${own}`, "socket");
}

const KEY = { name: "ECDSA", namedCurve: "P-256" } as const;

/**
 * The app's lasting key, which an extension that joined answers from then on,
 * so it is made once and kept, readable by this person alone.
 */
async function appIdentity(file: string): Promise<Identity> {
  const { subtle } = webcrypto;
  try {
    const kept = JSON.parse(await readFile(file, "utf8")) as Record<
      "publicKey" | "privateKey",
      JsonWebKey
    >;
    return await identityOf({
      publicKey: await subtle.importKey("jwk", kept.publicKey, KEY, true, ["verify"]),
      privateKey: await subtle.importKey("jwk", kept.privateKey, KEY, false, ["sign"]),
    } as CryptoKeyPair);
  } catch {
    const pair = await newIdentityKeys(true);
    await mkdir(join(file, ".."), { recursive: true, mode: 0o700 });
    writePrivate(
      file,
      JSON.stringify({
        publicKey: await subtle.exportKey("jwk", pair.publicKey),
        privateKey: await subtle.exportKey("jwk", pair.privateKey),
      }),
    );
    return identityOf(pair);
  }
}
