import { describe, expect, it } from "vitest";
import { activatedApp } from "./appActivations";

// The maintainers' ask on outside request #2122: a Dock click a hidden Chrome
// takes is known by the app macOS says became active. This line, printed on
// macOS 27.3, is about the app that took over from a hidden Chrome, whose own
// number it also carries (`LSOtherASN`): reading that one would count a click
// the person never made.
describe("the app a line of lsappinfo is about", () => {
  it("is the one that became active, not the one it took over from", () => {
    expect(
      activatedApp(
        'Notification: kLSNotifyBecameFrontmost time=+0.629139s  dataRef={ "ApplicationType"="Foreground", "CFBundleIdentifier"="com.getinfinitary.infinitary", "LSASN"=ASN:0x0-0x10010:, "LSFrontApplicationSeed"=215, "LSMenuBarOwnerASN"=ASN:0x0-0x10010:, "LSMenuBarOwnerApplicationSeed"=203, "LSOtherASN"=ASN:0x0-0x549549: } affectedASN="Infinitary" ASN:0x0-0x10010:  context=0 sessionID=186a2 notificationID=0x104c71050',
      ),
    ).toBe("ASN:0x0-0x10010");
  });
});
