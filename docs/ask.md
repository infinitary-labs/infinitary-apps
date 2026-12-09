# Ask a question

A plain screen for one question at a time, for a person who wants an answer and not a conversation (`STRATEGY.md`: Infinitary is not a chat app).
It is a shell view (`ShellView` "ask", `src/renderer/src/app/AskScreen.tsx`) beside home and Settings.

## Reaching it

- The question button in the top bar, left of Settings, on home.
- The command `ask.open`, Ask a question, chosen by name (`docs/keyboard.md`).
  It has no key of its own.
- Back, or Escape, returns home.
  Focus lands in the field.

## What it does

- One field and one Ask button; Ctrl or ⌘ with Enter asks too.
- The question goes to the first mate as an ordinary message (`conversation.send`), so it is saved and read like one typed on home.
- The answer is the reply line the core keeps for that message (`lastTurn`), shown whole (its `words` when it has them).
  A turn that failed shows the plain words for the problem, as on home.
- Send follows the main message field's holds (`askSendRefusal` in `src/renderer/src/app/commandRefusals.ts`): before first-run connection, while recording or choosing a dictation key, and on a view-only computer whose Can control is off.
  While held, Send is disabled and the reason shows.
- An answer counts only once a newer round has begun, so asking the same question twice never shows the first reply as the second's.
- Nothing is kept on this screen: no history, no list of earlier questions.
  Leaving the screen clears it.
- A question that needs a decision raises a card as it does anywhere.
  Cards show on home, not here.

## In the web view

The web view watches by default (`docs/web-view.md`, "What a page may ask"), so asking from it needs `INFINITARY_WEB_VIEW_REACH=full`; a watching page shows the screen and its send is refused.
