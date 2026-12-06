import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { claimLink } from "@core/devices/dial";
import { JoinedHome } from "@core/devices/joinedHome";
import { expect, test } from "@playwright/test";
import { parsePairingLink } from "@shared/devices";
import * as m from "@shared/i18n/messages.generated";
import { connectClient } from "../helpers/connectionClient";
import { writeTailscaleStandIn } from "../helpers/tailscaleStandIn";
import { ask, linkInTab, openDevices, selectDevice } from "./deviceFixtures";
import { launchApp } from "./launch";
import { pressKey } from "./windowKeys";

/**
 * Built-in Tailscale in Settings -> Devices (INF-9620 part 1):
 * - Off by default.
 * - Keyboard-accessible switch turns it on, shows Tailscale sign-in, then
 *   account, device name, key expiry, and MagicDNS/HTTPS console warning.
 * - Pairing links carry its Tailscale address while on and drop it when off.
 * - A paired device arriving over the built-in Tailscale channel reads
 *   "reached over Tailscale as <name>".
 * - First mate app_change for device-tailscale raises the consent card.
 */
test("built-in Tailscale switch, sign-in, link address, caller label, and first-mate consent card", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "inf-e2e-ts-"));
  const triggerFile = join(scratch, "signed-in.flag");
  const peerListenFile = join(scratch, "peer-listen.txt");
  const standIn = writeTailscaleStandIn(scratch, {
    initialState: "NeedsLogin",
    signInTriggerFile: triggerFile,
    peerListenFile,
    account: "alex@example.com",
    dnsName: "infinitary-studio.tail1234.ts.net",
    tailscaleIPs: ["100.64.0.42"],
    keyExpiry: "2027-06-15T00:00:00Z",
    magicDnsEnabled: false,
    httpsEnabled: false,
    caller: {
      nodeName: "alex-iphone",
      dnsName: "alex-iphone.tail1234.ts.net",
      loginName: "alex@example.com",
      tailscaleIP: "100.64.0.99",
    },
  });

  const app = await launchApp({
    withMockProvider: true,
    env: { INFINITARY_TAILSCALE_BIN: standIn },
  });
  try {
    const { page } = app;
    await openDevices(page);

    const tsRow = page.locator('[data-device-way="tailscale"]');
    await expect(tsRow).toBeVisible();
    await expect(tsRow).toHaveAttribute("data-on", "no");

    // Toggle on via keyboard (focus + Space on the switch).
    const toggle = tsRow.getByRole("switch", { name: "Built-in Tailscale" });
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await pressKey(toggle, "Space");

    // Needs login -> Sign in button appears.
    await expect(tsRow.locator("[data-tailscale-sign-in]")).toBeVisible();

    // Complete stand-in sign-in -> Running with account, name, expiry, and DNS/HTTPS warning.
    writeFileSync(triggerFile, "ok", "utf8");
    await expect(tsRow).toHaveAttribute("data-on", "yes");
    await expect(tsRow).toContainText("infinitary-studio.tail1234.ts.net");
    await expect(tsRow).toContainText("alex@example.com");
    await expect(tsRow).toContainText("2027");
    await expect(tsRow.locator("[data-tailscale-dns-warning]")).toBeVisible();
    await expect(tsRow.locator("[data-tailscale-console]")).toBeVisible();

    // Pairing link carries the built-in Tailscale address while on.
    await page.locator('[data-device-add="mac"]').click();
    await page
      .getByRole("button", { name: "Paste a link into Infinitary there", exact: true })
      .click();
    const link = (await linkInTab(page).textContent()) ?? "";
    const parsed = parsePairingLink(link);
    const offered = [parsed.at, ...(parsed.also ?? [])];
    expect(offered.some((addr) => addr.startsWith("100.64.0.42:"))).toBe(true);

    // Pair a device and connect through the stand-in Tailscale forwarder -> "reached over Tailscale as alex-iphone".
    const peerAddr = readFileSync(peerListenFile, "utf8").trim();
    const grant = await claimLink(
      link,
      { kind: "mac", name: "Alex iPhone", system: "ios" },
      {
        target: { address: peerAddr },
      },
    );
    const conn = await connectClient({ ...grant, at: peerAddr });
    try {
      const row = await selectDevice(page, grant.deviceId);
      await expect(row).toContainText(m.settingsDevicesReachedTailscaleAs({ name: "alex-iphone" }));
    } finally {
      await conn.close();
    }

    // Toggle off via keyboard -> stops helper and removes Tailscale address from new links.
    await page.locator('[data-device-select="this-mac"]').click();
    await pressKey(toggle, "Space");
    await expect(tsRow).toHaveAttribute("data-on", "no");

    // Verify a new pairing link no longer carries the Tailscale address once off.
    await page.locator('[data-device-add="mac"]').click();
    await page
      .getByRole("button", { name: "Paste a link into Infinitary there", exact: true })
      .click();
    const offLink = (await linkInTab(page).textContent()) ?? "";
    const offParsed = parsePairingLink(offLink);
    const offOffered = [offParsed.at, ...(offParsed.also ?? [])];
    expect(offOffered.some((addr) => addr.startsWith("100.64.0.42:"))).toBe(false);

    // First mate app_change for device-tailscale raises the consent card (never mutates directly),
    // and pressing Turn on Tailscale opens Devices and turns the switch on.
    await page
      .getByRole("button", { name: "Back", exact: true })
      .click()
      .catch(() => {});
    await ask(page, "device-tailscale", { enabled: true });
    const turnOnButton = page.getByRole("button", { name: "Turn on Tailscale", exact: true });
    await expect(turnOnButton).toBeVisible();
    await turnOnButton.click();
    await expect(tsRow).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await expect(tsRow).toHaveAttribute("data-on", "yes");
  } finally {
    await app.close();
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("controlling computer shows distinct Tailscale row for this computer and signs in separately from the home", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "inf-e2e-ts-view-"));
  const triggerFile = join(scratch, "air-signed-in.flag");
  const airStandIn = writeTailscaleStandIn(scratch, {
    initialState: "NeedsLogin",
    signInTriggerFile: triggerFile,
    account: "alex@example.com",
    dnsName: "infinitary-macbook-air.tail1234.ts.net",
    tailscaleIPs: ["100.64.0.55"],
    keyExpiry: "2027-08-20T00:00:00Z",
    magicDnsEnabled: true,
    httpsEnabled: true,
  });
  const proData = join(scratch, "pro");
  const airData = join(scratch, "air");
  const pro = await launchApp({
    userDataDir: proData,
    env: {
      INFINITARY_DEVICE_NAME: "MacBook Pro",
      INFINITARY_JOINS_FROM_ANOTHER_MAC: "1",
    },
  });
  let air: Awaited<ReturnType<typeof launchApp>> | null = null;
  try {
    const link = (await pro.page.evaluate(() => window.infinitary.devices.invite({ kind: "mac" })))
      .link;
    const grant = await claimLink(link, {
      kind: "mac",
      name: "MacBook Air",
      window: true,
      user: { name: userInfo().username, uid: userInfo().uid },
    });
    new JoinedHome(join(airData, "joined")).join(grant, Date.now(), "MacBook Pro");

    air = await launchApp({
      userDataDir: airData,
      env: { INFINITARY_TAILSCALE_BIN: airStandIn },
    });
    const { page } = air;
    await openDevices(page);

    // Distinct row and switch label for this controlling computer vs the home computer.
    const localBox = page.locator("[data-local-tailscale]");
    await expect(localBox).toBeVisible();
    await expect(localBox).toContainText(m.settingsDevicesTailscaleThisComputerTitle());
    const localToggle = localBox.getByRole("switch", {
      name: m.settingsDevicesTailscaleThisComputerSwitch(),
    });
    await expect(localToggle).toHaveAttribute("aria-checked", "false");

    // Toggle this controlling computer's built-in Tailscale on via keyboard and complete sign-in.
    await pressKey(localToggle, "Space");
    await expect(localBox.locator("[data-tailscale-sign-in]")).toBeVisible();
    writeFileSync(triggerFile, "ok", "utf8");
    await expect(localBox.locator('[data-device-way="tailscale"]')).toHaveAttribute(
      "data-on",
      "yes",
    );
    await expect(localBox).toContainText("infinitary-macbook-air.tail1234.ts.net");
    await expect(localBox).toContainText("alex@example.com");

    // Sign out from this controlling computer's built-in Tailscale device.
    await localBox.getByRole("button", { name: m.settingsDevicesTailscaleSignOut() }).click();
    await expect(localBox.locator('[data-device-way="tailscale"]')).toHaveAttribute(
      "data-on",
      "no",
    );
    await expect(localBox.locator("[data-tailscale-sign-in]")).toBeVisible();
  } finally {
    await air?.close();
    await pro.close();
    rmSync(scratch, { recursive: true, force: true });
  }
});
