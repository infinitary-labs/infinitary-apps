# A roster row of an ended stay

The home reads a computer's roster once per contact, so a row can name a stay that a move off that computer ended since.
Whenever the home asks whether a task is caught up on a computer (`PlacedSessions.ready`), it judges the row's stay again against the stay it holds there now (`stayFor`, `rosterRowOfStay`).

- A row of an ended stay holds no events still to hear.
- On a computer the task holds nothing on now,
  no stay there and none arriving by a move under way,
  such a row reads as caught up:
  the task moves back there at once while that computer stays connected,
  with no wait for the home to read the fresh place it would keep there.
- On the computer a task just moved back to, the row of the stay it left reads as counting nothing, so the new stay's words go there without waiting for that computer to connect again.
- A row with no stay, from a computer without `stay-numbers.md`, is read as before: the task moves back there once that computer connects again.
