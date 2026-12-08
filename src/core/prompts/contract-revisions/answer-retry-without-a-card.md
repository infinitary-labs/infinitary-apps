# The answer retry for a message under no card says to leave answers_message out

Issue #880: a first mate answering a captain's message that was not a reply under a card had its `emit_card` call refused on every try, so the answer never reached a card.
The retry wake for such a message (`answer-missing`) said nothing about `answers_message`, and the first mate filled it with the message's `open_asks` id, written bare, which the model client refused as unreadable before any app tool saw the call.

What the first mate is now told:

- The `answer-missing` wake, when the message was not a reply under a card, says it has no number for `answers_message` and to leave that field out. The retry for a reply under a card is unchanged and still names the card and the message's number.

Home: the `answer-missing` wake.
No tool's name, description or schema changed, so the first mate's fixed context does not grow; the wake grows by about 25 tokens on the retries it reaches.
