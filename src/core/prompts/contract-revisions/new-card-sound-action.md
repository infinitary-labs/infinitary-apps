# The new-card sound action

Issue #396 asks for a short sound each time a new card arrives, with a setting to turn it on and off; its approved plan adds a chime picker with Glass fifth as the default and lets the first mate change both when asked.

What the first mate is now told:

- A new `new-card-sound` value in the `app_change` tool's action list, and a `new-card-sound` line in the catalog `app_state` serves: Sound for new cards, when asked; `on` turns the window's short chime for each card it never held before on or off (off is the default), one chime for cards arriving together and a second of quiet after each; `chime` picks glass (Glass fifth, the default), bell (Small bell), marimba, drop (Soft drop) or dingdong (Ding-dong); it changes only this computer's window, never any card.
- The `app_state` reading of the setting is `{ on, chime }`, and the Activity line reads "sound for new cards on, chime glass" or the like.

The rule's one home is the `new-card-sound` catalog line; no other served sentence changes.

Cost: the fixed context grows by the one action name in the `app_change` action list, a few tokens; the catalog line, about 90 tokens, is read through `app_state`.
