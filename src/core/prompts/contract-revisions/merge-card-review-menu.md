# Merge card review menu

The captain asked that every merge card for an open pull request offer a Request review menu, with a suggestion of who fits the change best (INA-86, approved).

`show_merge_card` takes an optional `reviewers` list: up to five `{login, why}`, best fit first, each with one line on why.
Its home is that tool's description and parameters, one sentence and one parameter, about 90 tokens.

The app owns the rest, once a view draws the menu (none does yet): the menu button, the check that each login can approve and did not open the pull request, and the one write that marks a draft ready and asks the picked people on the captain's press.
A crewmate declares no menu action; the saved-story card still refuses every action but its merge.
Once the menu is live, the answer to `show_merge_card` names any login the app did not list and why, so the crewmate can suggest others; until then the suggestions are ignored and the answer names none.
