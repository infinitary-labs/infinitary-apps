# Pressing a task that waits

Pressing a row in Tasks, or a line under Your asks, follows the kit's `PhoneBoard.opening`.
What waits on the captain comes forward on Home: a card put aside comes back first, one its author ended while it was put aside included, and a first mate's question shows as its card.
A task that waits with nothing opens its record.

These follow `PhoneBoard.openingFromKey`, through `TaskPress.key`, which opens the record unless the task waits on the captain:

- a related task's key in a record;
- a key in Activity or in a panel;
- a crewmate's Open task;
- a working task's row in the home screen widget, once the board is read.

A card's own key at its head, and a panel's Open record, always open the record.
A row's long press still offers the record, where Decline and Dismiss are.
