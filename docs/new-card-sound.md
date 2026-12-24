# Sound for new cards

The desktop window can play a short chime each time a new card arrives while the app window is open, even when it is minimized or behind other windows.
It answers issue #396: a switch, off until someone turns it on, and a chime picked from a list, with Glass fifth as the default.
The phone apps do not play it.
Every chime is a few oscillators made on the computer, as the ambient music's instruments are (`docs/ambient-music.md`): no sound file ships and nothing leaves the computer.

## Turning it on

Settings → Appearance → Sound ends with two rows (`src/renderer/src/settings/AppearanceTab.tsx`): Sound for new cards, a switch, and Chime, a list of the five chimes, with the chosen chime's line under its title.
Picking a chime plays it once, whether the switch is on or off, so the person hears what they chose.
Both are part of the window's look (`newCardSound` and `newCardChime` in `src/shared/preferences.ts`), which the core keeps in a row of their own, `new-card-sound`, only while the switch is on or a chime other than Glass fifth is picked, so an older build never meets them (`src/core/storage/settingsStore.ts`).
A chime this build does not know, saved by a newer one, is kept, and shows and plays as Glass fifth (`newCardChimeOf`, `src/shared/newCardChimes.ts`).
A view from before the change is never sent them (`src/shared/contract-changes/new-card-sound.md`).
The first mate turns it on or off and picks a chime when asked, through its `new-card-sound` setting (`src/shared/appearanceActions.ts`), and each change leaves one Activity line.
Settings search finds both rows by their titles and by words such as chime, alert and new card.

## The chimes

Each chime is drawn in `src/renderer/src/cards/newCardChimes.ts`, under a second long, with its peak about 15 dB below full scale, and plays at that one level.

| Id | Name | What it is |
| --- | --- | --- |
| `glass` | Glass fifth | Two soft glass tones rising a fifth, A5 then E6, 90 ms apart. The default. |
| `bell` | Small bell | One C6 bell tone whose bright partials fade first. |
| `marimba` | Marimba | Three quick wooden notes up a C major chord, 70 ms apart. |
| `drop` | Soft drop | One low G5 tone sliding down by 30%, like a bubble. |
| `dingdong` | Ding-dong | Two glass tones falling a major third, E6 then C6, like a quiet doorbell. |

## When it plays

The card stack announces each list it applies that shows cards the window never held before, wherever they land, in front of the shown card or behind it (`applyCards`, `src/renderer/src/app/stackActions.ts`, and `src/renderer/src/cards/newCardSignal.ts`).
A crewmate's card is new when it reaches the stage at its author's close-out, not when it is first listed, and a card raised again under the same id after it ended is new again.
Not new: the cards listed when the window opens, a card revised in place, a reply its author answered, a card brought back from aside, a card the project focus held back and then lets through, and a card the window let go before its owner listed it again, as accepting an offer does.
The signal decides by every card the window has held on its stage since it opened, in any state, by id and lifecycle (a reopen starts a new one, `docs/card-threads.md`), kept past a card's leaving for that last case.

The chime starts with no press, as the window's own sounds do: the window's page is given one before its first script runs (`src/preload/index.ts`, and `docs/live-prototype-security.md`, "Sound").

One list is one chime, however many cards it brings.
After a chime, at least a second of quiet passes after it ends before another can play, and an arrival in that time plays nothing, so a burst of cards sounds once (`QUIET_AFTER_CHIME_SECONDS`, `src/renderer/src/cards/newCardSound.ts`).
It plays nothing while voice input listens, since the microphone would hear it, during a call with the first mate, and while a card's sound clip or a demo recording with sound plays, by the same rule as the ambient music (`shouldHush`, `src/renderer/src/ambient/ambient.ts`).
It plays while the window is minimized, hidden or behind other windows, since that is when a person needs it, and never once the window is closed: the app keeps running in the Dock or tray with no window, and its notifications there are silent (`src/main/host/electronHost.ts`).

Only the main window follows the signal (`followNewCardSound`, called from `src/renderer/src/main.tsx`): the card overlay reads the same cards and stays silent, so one arrival never plays twice.
Each chime opens its own audio and closes it when the chime ends, since an open audio context holds the computer awake.
A window that cannot open audio plays nothing and keeps no quiet, so the next arrival tries again.

The ambient music's own waiting chime is separate and unchanged: it answers a card landing behind the shown one, in time with the music, so with both on a person may hear both.

## Seeing it in a test

The window counts what it played on the document: `data-new-card-sounds` for arrivals, `data-new-card-previews` for the picker's previews, and `data-new-card-chime` names the last chime it played.
`tests/browser/new-card-sound.test.tsx` drives the switch and the list by keys and counts the chimes as cards arrive; `src/renderer/src/cards/newCardSignal.test.ts` owns which lists are new.
