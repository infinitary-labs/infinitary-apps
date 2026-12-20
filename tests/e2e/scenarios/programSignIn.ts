import { BROWSER_SIGN_IN_STEP } from "../../../src/core/pi/cardTool";
import { browser, lookingAgain, MOCK_LEAVE_WAITING, toolAnswers } from "../browserScript";
import type { Scenario } from "../mockProvider";
import { calledTool, providerMessages } from "../providerRequest";

/**
 * A crewmate signing a program on this computer in through its task's
 * browser (task-browser-program-sign-in journey): it opens the address its
 * brief names - the program's launcher, the provider's authorize address,
 * or the provider's sign-in page - which the provider answers by keeping
 * any pending request in the browser's cookies and showing its bare sign-in
 * page, then asks the captain to sign in on the site the brief names with
 * `browser_sign_in`, on a card titled by the address, and reports.
 */
export const PROGRAM_SIGN_IN_MARKER = "sign the program in at ";
export const PROGRAM_SIGN_IN_ON = " on ";
export const PROGRAM_SIGN_IN_ASKED = "I asked the captain to sign the program in.";

/**
 * The card that asks to sign in after opening `url`, named by its path and
 * any `state` it carries: a request card stays in the stack after the
 * captain's click, so two requests at one path need two names.
 */
export function programSignInCard(url: string): string {
  const { pathname, searchParams } = new URL(url);
  const state = searchParams.get("state");
  return `Sign the program in from ${pathname}${state ? ` for ${state}` : ""}`;
}

export const programSignIn: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream) return undefined;
    const ask = body.match(/sign the program in at (http:\/\/[^\s"\\]+) on ([^\s"\\]+)/);
    if (!ask) return undefined;
    const url = ask[1] as string;
    const site = ask[2] as string;
    if (calledTool(body, "report")) return { text: "done" };
    const calls = lookingAgain(body, () => {
      const answers = toolAnswers(providerMessages(body));
      if (answers.length === 0) return [browser("open", url)];
      if (answers.length === 1) {
        return [
          {
            name: "emit_card",
            args: {
              id: "program-sign-in",
              title: programSignInCard(url),
              body: "<p>The program needs your sign-in, so I paused the browser on its sign-in page.</p>",
              browser_handoff: {
                site,
                reason: "The program needs your sign-in",
                after: "check that the program is signed in",
              },
              browser_sign_in: true,
              actions: [
                { id: "leave", label: MOCK_LEAVE_WAITING },
                {
                  id: "sign-in",
                  label: BROWSER_SIGN_IN_STEP,
                  default: true,
                  effect: { kind: "open", target: "browser" },
                },
              ],
            },
          },
        ];
      }
      return [{ name: "report", args: { text: PROGRAM_SIGN_IN_ASKED } }];
    });
    return calls ? { calls } : undefined;
  };
