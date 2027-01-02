import { UNKNOWN_OUTCOME_WORDS } from "@shared/taskBrowser";
import { browserCommand } from "../browser/commandWords";

/**
 * A task's browser went while its crewmate's hand-off card still waited for
 * the captain (docs/task-browser.md, "Asking for help"), in its crewmate's
 * words. Served only to the crewmate, so it stays English.
 */
export function browserGoneWords(closed: boolean): string {
  const how = closed
    ? "its window was closed on that computer"
    : "it stopped working, so its page is gone";
  return `The browser behind your hand-off card is gone: ${how}. The card's button can no longer open its page. Run ${browserCommand("open <url>")} to open the page again, then raise a fresh browser_handoff card so the captain's press opens a page; or carry on without the browser if you no longer need the captain's help there. If the card was about something whose outcome is unknown, such as a payment the site never confirmed, it still is: never submit, reload or resend it, and check where the site lists it, such as its bookings, before you ask. ${UNKNOWN_OUTCOME_WORDS}`;
}
