# Delegate reads of cut pastes

The first mate receives the complete pasted text when the main message's typed words and pastes together fit its existing send limit.
Larger pastes still carry the existing preview and full-text pointer.
When answering needs the omitted text, the first mate delegates a read to a crewmate instead of asking for a resend.

The one home of this guidance is the pasted-file rule in `FIRSTMATE_PROMPT_CORE`.
It adds about 33 tokens by the fixed-context character count and gives the first mate no file tool.
The sentence is a ceiling for models that overlooked the retained file and requested the same text again.
