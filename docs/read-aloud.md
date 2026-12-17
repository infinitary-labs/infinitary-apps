# Reading cards aloud

The desktop window can read the card at the front aloud, with a voice this computer already has, for people who take a card in better by ear than by eye.
It is off until someone turns it on, and nothing leaves the computer: only voices that run on it (`localService`) are used, and a card's page is sent offsets, never words.
The phone apps do not read cards aloud yet.

## Turning it on

A Read cards aloud button, an `IconButton` with Lucide's `speech` mark, sits just before the sound button on the main screen, on or off; the Settings screen does not show it.
Settings → Appearance → Sound has the same switch, Read cards aloud, off on a fresh install, with a Voice picker and a Speed slider after the ambient music's rows.
The button, its key (`reader.toggle`, ⌥⌘R, Ctrl+Alt+R on Linux and Windows) and the switch are one on/off, as the sound button's are (`docs/ambient-music.md`).
Off, its mark is in the muted foreground; reading, in `--accent`.
On a computer with no voice that runs locally the button and Settings' switch are marked off with the reason, and the key refuses with it; the saved switch is left as it was, and the reader starts as soon as a voice appears, without a new press.

`readAloud`, `readSpeed` (0.75 to 2, normal speed 1) and `readVoice` (a voice's `voiceURI`; missing means the best voice this computer has) are part of the window's look (`src/shared/preferences.ts`), which the core keeps in a row of its own, `read-aloud`, so an older build never meets them (`src/core/storage/settingsStore.ts`, `src/shared/contract-changes/read-aloud.md`).
The first mate turns the switch on or off and sets the speed when asked, through its `read-aloud` and `read-speed` settings (`src/shared/appearanceActions.ts`), with no tool of its own; the voice is only picked in Settings, as the computer's own voices differ.
A Mac controlling another keeps its own, as it keeps the rest of its look (`docs/view.md`), so the voice is the one that computer has.
The pill and Settings write the one saved value through the one appearance writer (`appearanceSlice`), so they never disagree, and the next card and the next start use the voice and speed last played.
A saved voice this computer lacks reads as the best local voice, and the pill names which.

## What it reads

While the switch is on the reader (`src/renderer/src/cards/cardReader.ts`) reads the entry the stage shows, from its first sentence, then waits; each card that comes to the front is read from its start, and the reading of the card it left stops.
It reads the words Find in this card reads, in the same order (`docs/keyboard.md`, "Finding in the shown card"): the window's own words from `regionsOf` and `runsOf`, and each card page's from `find-read`; the reader reads only a live or past card's own title, body and facts (`readRegionsOf`), and stays silent on a task record, the conversation, and a thread shown in place of a card's body.
A page still drawing, or a scripted body whose page is not mounted yet, is waited for, asked again each beat for about ten seconds and then read without, so a slow card is read whole, not as the words it has drawn so far.
It splits each block of words into sentences with `Intl.Segmenter` in the app's language (`src/renderer/src/cards/readerText.ts`); a block change, which Find marks with a character no words hold, always ends a sentence.
A picture's `alt` text and a drawing's `aria-label` are read, as a sentence of their own, and a label is said and never marked, as `docs/live-prototype-security.md` says; the window's own words hold no pictures.
It speaks each sentence with the window's `speechSynthesis`, read at each use, at the saved speed and voice.

The sentence being said is lit in `--accent-dim` and its current word in `--accent`, drawn over the words with the CSS Custom Highlight API and never written into them.
A card's page draws them through `find-mark` with the highlight name `inf-read`, which draws `inf-read` and `inf-read-current` and leaves Find's `inf-find` marks as they are; the window draws the same names on its own words (`src/renderer/src/cards/cardReader.css`).
The page answers with the word's box, and the window scrolls the card only when the word is out of sight.
A scroll by the person, in the card's body or the page, stops the card following the voice; Back, Next or a click on a sentence brings it back.
When the card at the front goes or is replaced, the reader stops or starts over on the new one.
A new page with the same words, as a theme or font change draws, keeps the place and whether the reader is playing, paused or finished; a revision with other words starts over.
A closed folded section opens when the reading reaches words inside it, and not before, as it does for Find; a click on a card page's sentence ignores a click that ends a selection.
While reading, and after the last sentence while the switch is on, a click on a sentence of the shown card reads from there, whichever part of the card is being said: a card's page keeps its read while the reading is elsewhere and sends the clicked offset in `read-click` (`FRAME_FIND_SCRIPT`), never its words.
The page posts it whenever it holds a read, also after the last sentence and with the switch off; the window decides whether the click starts a reading.

A change of speed or voice takes effect at once: the reader says the current sentence again.

## The pill

Resting the pointer on the button for half a second, or Tab to it, opens a pill to its left, as the sound button's does (`src/renderer/src/ambient/soundControl.css` serves both): Back, Pause or Carry on, and Next by sentence and a count such as `3 of 37`, shown only while reading, then the voice's name, which opens the list of this computer's voices in the app's language, Premium and Enhanced first, then a speed slider with its value.
Left and Right change the speed by 0.25 from the button and the slider; Esc closes the list, then the pill.
The open pill and list are `-webkit-app-region: no-drag`, since the top bar drags the window.

## Keys

Seven window commands run in the shell page (`docs/keyboard.md`): `reader.toggle`, `reader.voice` (opens the pill on the voice list), `reader.pause`, `reader.next`, `reader.previous`, `reader.faster` and `reader.slower`; only the first has a key.
Voice, Pause, Next and Back refuse with a reason while Settings is open, where the pill is not drawn; Pause, Next and Back also refuse while nothing reads; Faster and Slower refuse at the ends of the range.

## One sound at a time

The ambient music hushes while the reader speaks, by the check that hushes it for a card's sound clip (`shouldHush` in `src/renderer/src/ambient/ambient.ts`).
A card's clip, a demo recording with sound, voice input and a call with the first mate (`docs/live-voice.md`) pause the reader, which carries on once they stop.
While nobody is at the computer (`src/renderer/src/ambient/presence.ts`) the reader starts no new card, and reads the front card once someone is back; where the computer cannot tell, it reads as it does when someone is there.
The presence and any other sound are checked again just before a sentence is spoken, and a pause for either holds until it ends.

## Limits

- Find and the reader each keep their own read of a card page and their own marks (`inf-find` and `inf-read`), so neither ends the other's.
- Whether a voice sounds natural is the computer's; the reader only chooses among its local ones.
