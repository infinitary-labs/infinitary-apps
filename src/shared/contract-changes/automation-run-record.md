Adds `inf:automation:run`, a read that reaches the home alone: one automation run by its rule's id and its run id while its record is kept, however many newer runs `inf:automation:history` lists first, or null when the rule keeps no such run.
It answers the run as the history does, plus `folded` on an event rule's run: how many of its delivered events joined it while it waited unsent, left out when an event was saved before events were marked and the count is unknown.
A view never asks it, so an older view reads the history as before.
