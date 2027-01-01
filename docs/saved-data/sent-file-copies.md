# Where a sent file's copy is recorded

A file the captain sent opens from the record that sent it (`docs/composer.md`,
"Files you sent"),
so each record keeps a reference to the kept copy:
`kind`, `name`, `path`, `bytes` and `sha256`.
A message to the first mate already kept that in `captain_asks.images_json`.
A card's thread line keeps it in `card_messages.files_json`,
a steer in `fileCopies` beside `files` on its event,
and what a card's field sent with a choice on each row of `sentFiles` (`ChoiceCarriedRecord`).
All are existing JSON,
so no migration adds them.
A record saved without the reference reads as before,
and its row shows a name and size;
a choice's kept files still open from `keptFiles`.

An older build keeps only the name and size of a thread line's entry or a choice's row,
and ignores `fileCopies` on a steer,
though it leaves them in the event data its views read.
It reads a choice record strictly,
so a new field beside `sentFiles` would make it read the whole choice as one that carried nothing;
a field on a row it strips.
Nothing is rewritten or deleted,
and the format revision stays at 1.

The window host's `saved-card-files/` also holds what was saved from a sent file,
one record per line that sent it,
under a key no card's id can take.
