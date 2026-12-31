# A card may name `computers.runs`

Outside issue #1549: a custom panel had no read for the heavy runs waiting and running on each computer, so one that showed them had to read the computers itself.

The card tool's `reads` parameter lists every read a card's script may name, and that list now includes `computers.runs`.
No rule is added or removed, and the fixed context grows by about 4 tokens.
