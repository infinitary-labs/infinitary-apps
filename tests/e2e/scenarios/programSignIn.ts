import { BROWSER_SIGN_IN_STEP } from "../../../src/core/pi/cardTool";
import { browser, lookingAgain, MOCK_LEAVE_WAITING, toolAnswers } from "../browserScript";
import type { Scenario } from "../mockProvider";
import { calledTool, providerMessages } from "../providerRequest";

/**
 * A crewmate signing a program on this computer in through its task's
 * browser (task-browser-program-sign-in journey): it opens the program's
 * authorize address, which the provider answers by keeping the pending
 * request in the browser's cookies and showing its bare sign-in page, then
 * asks the captain to sign in there with `browser_sign_in`, and reports.
 */
export const PROGRAM_SIGN_IN_MARKER = "sign the program in at ";
export const PROGRAM_SIGN_IN_CARD = "Sign the program in";
export const PROGRAM_SIGN_IN_ASKED = "I asked the captain to sign the program in.";

export const programSignIn: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream) return undefined;
    const ask = body.match(
      /sign the program in at (http:\/\/127\.0\.0\.1:\d+\/oauth\/authorize\?[^\s"\\]+)/,
    );
    if (!ask) return undefined;
    const url = ask[1] as string;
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
              title: PROGRAM_SIGN_IN_CARD,
              body: "<p>The program needs your sign-in, so I paused the browser on its sign-in page.</p>",
              browser_handoff: {
                site: new URL(url).host,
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
