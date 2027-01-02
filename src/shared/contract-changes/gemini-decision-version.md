# A Gemini decision model pick may name a version

The Decisions view (`inf:settings:decisions` and its four write answers) and `inf:settings:decisions:set` may now carry an optional `geminiModel` field naming which Google Gemini Decision version (`gemini-decision-1` or `gemini-decision-2`) answers when Gemini is chosen.
A home sends `geminiModel` only to a view that lists this change, and a view offers Gemini Decision 2 only when its home sends `geminiModel`.
To a view from before, a home leaves `geminiModel` out, and whenever the saved Google version is `gemini-decision-2` it omits the Gemini row (and hides an active Decision 2 pick as auto, while preserving another active answerer such as auto or Jev) so an older window neither labels Decision 2 as Decision 1 nor re-enables Decision 2 without an explicit pick.
A write without `geminiModel` leaves the saved Google Gemini Decision version as it is.
