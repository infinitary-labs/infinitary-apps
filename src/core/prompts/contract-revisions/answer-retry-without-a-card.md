# The answer retry for a message under no card says to leave answers_message out

Issue #880: a first mate answering a captain's message that was not a reply under a card had its `emit_card` call refused on every try, so the answer never reached a card.
The retry wake for such a message (`answer-missing`) said nothing about `answers_message`, and the first mate filled it with the message's `open_asks` id, written bare, which the model client refused as unreadable before any app tool saw the call.

What the first mate is now told:

- The `answer-missing` wake, when the message was not a reply under a card, says it has no number for `answers_message` and to leave that field out. The retry for a reply under a card is unchanged and still names the card and the message's number.
- `emit_card`'s refusal of an `answers_message` that is not a message's number, such as an id written in quotes, adds what the field takes, with one example, and that a message with no such number, such as one typed outside any card, leaves it out. The crewmate's `emit_card` gives the same words.

Homes: the first rule is the `answer-missing` wake; the second is `emit_card`'s refusal, carried by the bound tool's new `refusalHints`, which the shared argument check adds after its own words when it refuses that parameter.
No tool's name, description or schema changed, so the first mate's and the crewmates' fixed context does not grow; the wake grows by about 25 tokens on the retries it reaches, and the refusal by about 60 tokens when it is served.
