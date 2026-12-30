# A standing direction is a yes only after a click

INF-22659's approved plan, part `standing-yes`; the captain picked "Only your click on a card showing its exact words" and "Changes to a direction you confirmed: its words, reach or end".
A direction counted as the captain's yes once a place their words were heard was cited, and it was changed or retired with no card.
Now a direction is their yes only once they clicked its exact words and reach, and changing a confirmed one waits for that click.

What the first mate is now told:

- The `direction` line of `app_change`: a direction is the captain's yes only once they clicked a card showing its exact words and reach, and the app builds that card.
  `from` says where they asked for the rule, saves it as guidance and puts the card up; with no `from` no card asks.
  Revising or retiring a confirmed direction saves nothing until they click; `pause` ends the yes at once and only their click resumes it.
  Its answer says what was saved, what waits and on which card.
- The `directions` block and its table: each row carries `confirmed` - true, false or paused - and `waiting` when a card asks about it; `heard` only says where words about it were said, and guidance never overrules a confirmed direction.
- The `directions` guide: the app builds the confirm card, so the first mate never writes its own; retiring one goes through `app_change`, whose card is the captain's choice.
- The shared card authoring text: the app builds the card for a direction's own change, and another card may offer words as a standing direction in one wording figure naming its reach (`data-inf-reach`) and the choice that accepts it (`data-inf-accept`).
- The fleet's work rule: no standing direction lifts the rule on terminals and administrator prompts.
- The override, merge at start, kept write, validation and correction words name a confirmed direction where they named a heard one, and a correction offer is kept by its click alone, never by words written on it.
- The `directions-to-confirm` wake is no longer sent: the app asks about earlier directions itself, on one card.

Homes: how a direction is saved and what its citation does are the `direction` line's; what a served row means is the `directions` block's; who builds the card is the `directions` guide's; the figure's marks are the card authoring text's; the administrator exception is the fleet's work rule's.
A crewmate is told the same through its served directions, the card authoring text and the refusals, which name a confirmed direction.
The host reads none of the captain's words: it compares the saved words and reach with the ones on the card they clicked.

