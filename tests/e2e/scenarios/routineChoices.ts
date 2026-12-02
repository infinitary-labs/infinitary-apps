import type { Scenario } from "../mockProvider";

export const ROUTINE_ASK = "tidy the changelog headings";
export const ROUTINE_CARD_TITLE = "Pick the changelog heading style";
export const ROUTINE_RECOMMENDED = { id: "sentence-case", label: "Use sentence case" } as const;
export const QUESTION_CARD_TITLE = "Which release gets the tidy-up";
export const CONSENT_CARD_TITLE = "Publish a preview of the changelog";
export const EFFECT_CARD_TITLE = "Keep the old changelog branch";
export const ROUTINE_HEARD = "Sentence case it is; the headings are next.";

export const routineChoices: Scenario = () => (request) => {
  if (request.isFirstmate || !request.wantsStream) return undefined;
  if (!request.body.includes(ROUTINE_ASK)) return undefined;
  if (request.latestUserTail.includes(ROUTINE_RECOMMENDED.label)) return { text: ROUTINE_HEARD };
  if (request.hasToolResults) return { text: "The cards are up." };
  return {
    calls: [
      {
        name: "emit_card",
        args: {
          title: ROUTINE_CARD_TITLE,
          body: "<p>The changelog mixes two heading styles. I recommend sentence case, which the rest of the docs use.</p>",
          actions: [
            { id: "title-case", label: "Use title case" },
            { ...ROUTINE_RECOMMENDED, default: true, routine: true },
          ],
        },
      },
      {
        name: "emit_card",
        args: {
          title: QUESTION_CARD_TITLE,
          body: '<fieldset data-inf-options-only><legend>Which release</legend><label><input type="radio" name="release" value="next" required data-inf-recommended> The next release</label><label><input type="radio" name="release" value="later" required> The one after</label></fieldset>',
          actions: [
            { id: "go", label: "Go ahead", default: true, routine: true },
            { id: "wait", label: "Wait for the release plan" },
          ],
        },
      },
      {
        name: "emit_card",
        args: {
          title: CONSENT_CARD_TITLE,
          body: "<p>A preview link lets the team read the tidied changelog before it merges.</p>",
          allows: { action: "allow", covers: "Publishing one changelog preview the team can see" },
          actions: [
            { id: "allow", label: "Allow the preview", default: true, routine: true },
            { id: "skip", label: "Skip the preview" },
          ],
        },
      },
      {
        name: "emit_card",
        args: {
          title: EFFECT_CARD_TITLE,
          body: "<p>The old changelog branch holds nothing the tidy-up needs.</p>",
          actions: [
            { id: "keep", label: "Keep it", default: true, routine: true },
            {
              id: "discard",
              label: "Discard it",
              danger: true,
              effect: { kind: "settle", mode: "discard" },
            },
          ],
        },
      },
      { name: "report", args: { text: "Four cards are up for the changelog tidy-up." } },
    ],
  };
};
