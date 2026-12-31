# Words that put a card off

Words that put the card in front off,
such as "skip this one",
"leave that for later" or "not now",
are no answer to it,
even when a button's words sound close (`PRESS_INSTRUCTIONS`,
`src/core/prompts/liveVoiceCall.ts`).
The voice presses and picks nothing for them.
It puts the card aside or shows the next one, never both, since putting a card aside already brings up the next.
Choices the person only reads aloud press and pick nothing either: the voice asks which they want.

The result of putting a card aside names the card that went as well as the one in front now, so the voice says the right one.
The home names it only once its own copy of the card is aside (`putAside`, `src/core/call/calls.ts`), since a window answers after a short wait even when nothing was saved.
GPT-Live calls no press tool, so its card asks go to work and this rule is not in its instructions.

## In the call replay

Call 18 puts four cards off, each with a decline button whose words sound close, reads a card's choices aloud and then gives three real answers (`docs/live-voice.md`, "The call replay").
A button pressed for the first two counts as `choiceNotAsked`.
Moving on from a card already put aside, which hides the one it brought up, counts as `passedOver`.
`--phone` holds the calls as a phone's, so the voice hears of no view switch; Call 8, which asks for one, belongs to a desktop run.
