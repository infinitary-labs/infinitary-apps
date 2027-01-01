# The first mate can set a project's Merge method

The ask on issue 2891: a project chooses how its pull requests merge.

What the first mate is now told:

- `project-settings` takes `mergeWay`: squash, rebase or merge, one the project allows where it lives, or null for the default order, and a merge past the branch rules is always a squash.

Home: the `project-settings` action line, and nowhere else.
The words cost about 80 tokens of the fixed context.
