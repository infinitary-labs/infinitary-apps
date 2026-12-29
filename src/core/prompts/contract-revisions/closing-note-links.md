# Closing-note links

Issue #492 asks that a closing note let the captain open the page it names, such as the issue a feedback report was published in.
The card frame already links a full web address written in a card's body, which holds the closing sentence in two places: a new closing note, and the close line on the task's own open card.
So `settle_task`'s `closing_sentence` description gains one sentence: when the sentence names an issue, pull request or other page, write the page's full address from a tool's answer or the task's evidence, and never guess one.
That description is the rule's one home; a first mate on commands reads the same sentence under the settle command's template.
The host still infers no page from the sentence or the evidence.
Counted at four characters to a token, the new sentence costs about 36 tokens in the typed tool's parameter description, and about 42 for a first mate on commands, where it shows as its own line under the template.
