# The typing hold

A card that arrives while the person types in the window waits off the stage until they stop, so a decision does not take the window in the middle of a sentence (issue #1801).

| Piece | Where |
| --- | --- |
| Typing | `typingInWindow` in `src/renderer/src/app/typingHold.ts`; the pause, `TYPING_PAUSE_MS`, in `src/shared/typingPause.ts` |
| The hold | `typingHeldAfter` in `typingHold.ts`, which `advance` in `src/renderer/src/app/predictedCards.ts` reads on the cards as the window draws them (`primitives/predicted-changes.md`), and `holdOf` and `typingHeldCardIds` in `stackActions.ts`, over the stack's own hold (`reconcileStack` in `stack.ts`) |
| The release | `followTypingHold` and `watchTypingHold` in `typingHold.ts`, and `releaseTypingHold` and `arriveFromTypingHold` in `stackActions.ts` |
| Where it starts | `followCardHolds` in `stackActions.ts`, which the window's store and the card overlay page (`startOverlayStore`) both call |

## What it holds

A card that arrives while the person types anywhere in the window waits off the stage until they stop (`typingHeldAfter`).
The card overlay holds the same way while the person types in its message box (`docs/card-overlay.md`).
It is held only where it would come to the front:
arriving on an empty stage,
in the same push that takes the shown card away,
or declared to take the stage (`holds_place`,
`docs/card-authoring.md`,
"Declared continuity").
Card changes reach the window grouped into one push (`cardBroadcast.ts`),
so whether the shown card stays is read from the stack as that push leaves it,
with the person's presses drawn over it:
when it goes,
the card behind it comes up,
or the stage stays empty,
until typing stops.
A declared card arriving while the person types in the shown card is not held: it waits as new, one page away, as "Declared continuity" says.
A card the person's own press brings is never held:
a card a refused, lost or dropped press returns comes back with the reason the press failed,
in front unless the person pressed something since (`primitives/predicted-changes.md`, "Operations and lifecycle"),
a card the person takes back with Undo comes back in front ("The wait before a send"),
and the cards brought back from aside come at the press.
Typing is the window having focus with the caret in a text field of the page,
such as the main message box or a card's reply field,
that holds words and took some within the last ten seconds (`TYPING_PAUSE_MS`).
A card's own frame, and a panel's, is left out: the window cannot see its keys, and a card in front already keeps the stage while the person types in it.
The hold uses the stack's held-back cards, as the project focus does (`docs/project-focus.md`, "The card stack"): a held card stays open in its task, and its author's work goes on.
Command search lists a held card as New, where a card the project focus holds says Other project (`cardSearchRows.ts`).
Going to a held card by voice brings it at once and names no place for it, where a card the project focus holds is named as held back (`voiceMove.ts`).
The hold is window memory only and saves nothing.
The iPhone, iPad and Android apps are not covered: they bring cards forward with code of their own.

## When the held cards come

The held cards come once typing stops: after a send or an emptied field, when focus leaves the field or the window, or after ten seconds with no words typed.
They come as if they arrived then (`releaseTypingHold`):
on an empty stage the first comes up,
and a declared card takes the stage,
unless focus then rests in the shown card's own field,
where it waits as new.
A card the person asks for comes at once:
a card they point at,
and the cards Put every card aside or bring them back brings back,
which the window draws at the press,
or, when it cannot, as the home's list shows them back (`comeThroughTypingHold`).
Only that ask comes through the typing hold:
the same card arriving again later while they type waits again.
The hold reads the field every quarter second while it holds a card, because a send clears the field from code, which fires no input event.
