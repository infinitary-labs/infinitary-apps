# Quiet mode

Quiet mode keeps new cards waiting in their tasks instead of coming onto the stage by themselves, so the person can write or start work without a decision taking the window.
Apart from it, a card that arrives while the person types waits until they stop.
Both answer issue #1801.

| Piece | Where |
| --- | --- |
| The saved choice | `appearance.quietMode` (`src/shared/preferences.ts`), kept in the `quiet-mode` settings row while on (`SettingsStore`, `docs/saved-data/quiet-mode.md`) |
| The switch | Settings → Appearance's Quiet mode row (`AppearanceTab.tsx`), the `cards.quiet` command, and the first mate's `quiet-mode` setting when asked (`src/shared/appearanceActions.ts`) |
| The hold | `holdOf`, `holdKey` and `applyHold` in `src/renderer/src/app/stackActions.ts`, over the stack's own hold (`reconcileStack` in `stack.ts`) |
| The count | `quietWaitingCards` in `src/renderer/src/app/quietMode.ts`, drawn by the top bar's `QuietMarker.tsx` and named in command search (`cardSearchRows.ts`) |
| Bringing the cards | `showQuietCards` in `stackActions.ts`, run by the marker and the `cards.quiet-show` command |
| The typing hold | `src/renderer/src/app/typingHold.ts` (`typingInWindow`; the pause, `TYPING_PAUSE_MS`, in `src/shared/typingPause.ts`), read by `arrivalsWhileTyping` in `stackActions.ts` |

## The hold

Quiet mode uses the hold the project focus already keeps (`docs/project-focus.md`, "The card stack"): while it is on, every card is held back off the stack, whatever its project.
A held card stays open in its task, whose row and record still show it, and its author's work goes on; only the stage leaves it out.
Turning quiet mode on takes every card off the stage, as focusing on another project does, so the window rests on the clear stage with the main message box.
Entries the window opened itself, a task's record, a browser view or a panel's card, stay where they are.
Turning it off lets every held card back; one that came while quiet mode was on comes back as new.

A card the person points at comes through the hold and stays on the stack while quiet mode stays on,
as under the project focus:
a task row's card,
a card picked in command search,
a notification's click,
the first mate's `show-card`,
or a card brought back with Put every card aside or bring them back.
The cards let through are kept under the hold they were pointed under (`holdKey`): the project focus, and quiet mode while it is on, so a change of either lets them go again.

The card overlay is opened by the person's own key to see their cards, so quiet mode holds nothing back there (`lookOf` in `src/renderer/src/app/appearance.ts`, `docs/card-overlay.md`).
Phones keep their own stack: quiet mode is the desktop window's look, like side-by-side views, and changes no notification.

## The count

While quiet mode is on, the top bar shows a quiet marker beside the settings gear: Quiet, and while cards wait, how many (`QuietMarker`).
It counts the cards quiet mode alone holds: a card the project focus also holds is counted by the project pill instead.
With cards waiting it is a button, and a press lets every one of them through and shows the first, as Show cards waiting in quiet mode (`cards.quiet-show`) does.
The person can also ask the first mate for them: its `show-card` brings each card it names.
Command search lists each waiting card as Quiet mode, where a card the project focus holds says Other project and one held while the person types says New.

## While the person types

With quiet mode off, a card that arrives while the person types anywhere in the window waits off the stage until they stop (`arrivalsWhileTyping`).
It is held only where it would come to the front: arriving on an empty stage, or declared to take the stage (`holds_place`, `docs/card-authoring.md`, "Declared continuity").
A declared card arriving while the person types in the shown card is not held: it waits as new, one page away, as "Declared continuity" says.
Typing is the window having focus with the caret in a text field of the page,
such as the main message box or a card's reply field,
that holds words and took some within the last ten seconds (`TYPING_PAUSE_MS`).
A card's own frame is left out: the window cannot see its keys, and a card in front already keeps the stage while the person types in it.

The held cards come once typing stops: after a send or an emptied field, when focus leaves the field or the window, or after ten seconds with no words typed.
They come as if they arrived then (`releaseTypingHold`):
on an empty stage the first comes up,
and a declared card takes the stage,
unless focus then rests in the shown card's own field,
where it waits as new.
A card the person asks for comes at once,
through the typing hold as through quiet mode:
a card they point at,
the cards the quiet marker shows,
and the cards Put every card aside or bring them back brings back.
Only that ask comes through the typing hold:
the same card arriving again later while they type waits again.
The hold reads the field every quarter second while it holds a card, because a send clears the field from code, which fires no input event.
