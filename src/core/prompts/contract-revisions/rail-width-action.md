# The first mate can set or reset a side rail's width

Issues #495 and #913 ask to resize a side rail by dragging it and to have the size kept.
Each side rail's inner edge now drags, and the first mate sets what the drag sets.

The new `rail-width` app action's line, its one home, takes a rail and either `share`, its part of the window's width, or `reset`.
The `panel` action's line now says its `reset` also puts both rails back to their default width.
Both lines are read from the action catalog when asked, so the fixed context does not grow beyond the action's name.
