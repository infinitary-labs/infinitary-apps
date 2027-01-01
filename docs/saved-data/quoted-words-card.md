# Whose button a card's quoted words are from

A merge card's saved body quotes the captain's words in two places: a standing override on its status line, and their answers in its Live validation section.
Where the words may be a button's label, the body keeps that button's card beside them (`src/shared/cardQuotes.ts`):
`data-words-card` on the override's state, and one empty `<template data-quoted-words>` after the section.
The attribute holds the card's id, or null where a standing direction said the words.
The element lists each answer's words with its card and leaves out one a direction gave, and a section with no other answer has none.
An agent's read marks a label by it ("An unsafe data reader", `docs/agents-reach.md`), and no screen shows it.
A copy shared as a link keeps neither ("The copy", `docs/card-links.md`).

No migration adds it.
A body saved before it names no card, so an agent's read marks its quote only where the words read as a click and the task, or one it is part of, is an unsafe data reader's.
The next redraw of an open card's status line adds it there.
An older build ignores both and draws the card as before, and the format revision stays at 1.
