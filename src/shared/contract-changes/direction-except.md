A standing direction may be saved for a whole project, named by its id or task key, and may leave some of that project's repositories out: a direction change takes an optional `except` listing those repositories by id or name, a direction's row carries `except` with each left-out repository's id and name, and each revision in its history carries `except` with their ids.
An older side never sends `except`, and reads a direction without it as one that leaves no repository out.
An older side asked to save a direction for a project's id or task key refuses it, as it did before.
The `knowledge.collections` read's ready answer carries an optional `projects` listing each whole project that directions are kept for, by id, name and count, which the browser's Directions filter offers as a project's own directions.
An older side never sends `projects`, and its filter offers repositories alone.
A line of the Integrations places read's `directions` carries an optional `whole` when it is a whole project's, so Settings tells it apart from a repository of the same name.
An older view reads that answer strictly and would refuse the whole list over the mark, so the connection leaves `whole` out of the `inf:integrations:places` and `inf:integrations:forget-place` answers for a view whose hello does not list this change, which names each line by its name alone.
