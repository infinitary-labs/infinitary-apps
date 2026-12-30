# Confirmed directions

Knowledge schema 7 adds four tables beside the directions in `knowledge/knowledge.sqlite`:

- `direction_confirmed` keeps the captain's yes to one revision, and when it was paused.
- `direction_waiting` keeps what a card asks about a direction.
- `direction_left` keeps the words they left as guidance.
- `direction_clicks` keeps the clicks that already gave a yes.

The first start on it judges the directions saved before once,
from their marks and kept cards (`docs/knowledge.md`, "Directions from before a click confirmed them").
An earlier build refuses a schema 7 collection as it refuses any newer one,
so its new agent work pauses until a build that knows the schema opens it.
