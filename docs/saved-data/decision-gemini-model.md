# Google Gemini Decision version

The chosen Google Gemini Decision version (`gemini-decision-1` or `gemini-decision-2`) lives in its own settings row,
`decision-gemini-model`,
written atomically alongside the strict `decisions` row when explicitly chosen (`docs/decision-models.md`).
An older build reading `decisions` never meets an unknown field and keeps answering with Gemini Decision 1, while preserving `decision-gemini-model` across writes that omit a version.
A view from before `gemini-decision-version` never receives `geminiModel` on any of the five Decisions channels;
whenever `gemini-decision-2` is saved,
the incompatible Gemini row is omitted (hiding an active Decision 2 pick as Auto while preserving another active answerer such as Auto or Jev) so an older window cannot label Decision 2 as Decision 1 or re-enable it implicitly.
A newer view on an older home that sends no `geminiModel` offers Gemini Decision 1 alone.
