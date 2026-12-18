# Where a step happens, and what a phone attaches

The captain approved building INA-4's plan with INA-8's pieces A to F, after two crew errors: a card named the computer whose window had answered as the place of a browser step that was on another computer, and the first mate sent the captain to attach a file type a phone cannot attach.

- In `FLEET_WORK` (`src/core/prompts/fleetWork.ts`), its one home: a phone attaches only photos to a message or a card reply, so any other file is asked from a computer's window with Add files. The first mate's fixed context grows by about 40 tokens.
- In the `app_change` answer for a hands action, its one home: the offered Settings button works only in a computer's window, and which computer is the first mate's.
- The crew's rule on where the captain is (`captainPlaceRule`, `src/core/pi/piResources.ts`) no longer calls the answering window the place where they are. A step in a browser or another app names a computer only when known, and otherwise the card asks. This is crew text only.
