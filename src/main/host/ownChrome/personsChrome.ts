import { execFile } from "node:child_process";
import { access, readlink } from "node:fs/promises";
import { posix, win32 } from "node:path";
import { promisify } from "node:util";
import { processAlive } from "@core/helper/lock";
import type { OwnBrowser } from "@shared/ownChrome/browsers";
import { RELAY_NAME } from "@shared/ownChrome/wire";
import type { RelayRegistration } from "./registration";

/**
 * Where the person's own Chrome or Edge keeps what this app needs of it
 * (docs/task-browser.md, "The person's own Chrome"): the folder or registry
 * key it finds the relay by, and the mark it leaves while it runs. Google
 * Chrome and Microsoft Edge in their standard folders alone; nothing of a
 * profile is read. Edge looks where Chrome's relay is registered too, so the
 * extension says which browser it is in (`@shared/ownChrome/channel.ts`).
 */
export type PersonsChrome = Pick<RelayRegistration, "manifests" | "setKey"> & {
  runs: () => Promise<boolean>;
};

/** i18n-exempt: folder and key names each browser gave, never shown */
const PLACES: Readonly<
  Record<OwnBrowser, { key: string; windows: string; mac: string; linux: string }>
> = {
  chrome: {
    key: "Google\\Chrome",
    windows: "Google/Chrome/User Data",
    mac: "Google/Chrome",
    linux: "google-chrome",
  },
  edge: {
    key: "Microsoft\\Edge",
    windows: "Microsoft/Edge/User Data",
    mac: "Microsoft Edge",
    linux: "microsoft-edge",
  },
};

/** Chrome's lock on macOS and Linux is a link to `<computer>-<process>`, left behind by a crash. */
async function lockHeld(lock: string): Promise<boolean> {
  try {
    const pid = Number((await readlink(lock)).split("-").at(-1));
    return Number.isInteger(pid) && pid > 0 && processAlive(pid);
  } catch {
    return false;
  }
}

export function personsChrome({
  browser,
  platform,
  home,
  env,
}: {
  browser: OwnBrowser;
  platform: NodeJS.Platform;
  home: string;
  env: NodeJS.ProcessEnv;
}): PersonsChrome {
  const place = PLACES[browser];
  if (platform === "win32") {
    const key = `HKCU\\Software\\${place.key}\\NativeMessagingHosts\\${RELAY_NAME}`;
    // i18n-exempt: folder names Windows gave, never shown
    const data = win32.join(
      env.LOCALAPPDATA || win32.join(home, "AppData", "Local"),
      place.windows,
    );
    return {
      manifests: "",
      setKey: async (manifest) => {
        const change = manifest
          ? ["add", key, "/ve", "/t", "REG_SZ", "/d", manifest, "/f"]
          : ["delete", key, "/f"];
        const done = promisify(execFile)(
          win32.join(env.SystemRoot || "C:\\Windows", "System32", "reg.exe"),
          change,
          {
            env,
            windowsHide: true,
          },
        );
        // A key that was never there is as good as one taken away.
        await (manifest ? done : done.catch(() => undefined));
      },
      // Windows removes this file as the process holding it ends, however it ends.
      runs: () =>
        access(win32.join(data, "lockfile")).then(
          () => true,
          () => false,
        ),
    };
  }
  // i18n-exempt: folder names macOS gave, never shown
  const data =
    platform === "darwin"
      ? posix.join(home, "Library/Application Support", place.mac)
      : posix.join(
          env.CHROME_CONFIG_HOME || env.XDG_CONFIG_HOME || posix.join(home, ".config"),
          place.linux,
        );
  return {
    manifests: posix.join(data, "NativeMessagingHosts"),
    runs: () => lockHeld(posix.join(data, "SingletonLock")),
  };
}
