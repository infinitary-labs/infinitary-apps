import { HERE, hereAs } from "./deviceNames";
import { LINK_SAY } from "./devices";

/** The device-invite card for a phone: the code to get the app, then the code to scan in it. */
export function phoneOffer(name: string | null, home: { this: string } = HERE) {
  return {
    cardId: "app-device-invite",
    title: name ? `Connect your ${name}` : "Connect your phone",
    paragraphs: [
      hereAs(LINK_SAY.phone[0], home.this),
      `Open Devices on ${home.this}. If no phone has joined yet, it first shows a code to get Infinitary from the App Store or Google Play, then the code to scan inside Infinitary on your phone. That link works once, for ten minutes. Only your click can make it, so I never see it.`,
    ],
    label: "Show the code",
    decline: "Not now",
    arrival: { phone: true as const },
  };
}
