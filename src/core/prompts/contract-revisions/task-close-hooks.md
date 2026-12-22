The Hooks line explains TaskCompleted, the reason a hook can keep a task open after a merge and how to retry the close.
With a close hook on, a `card-choice` wake brings the choice on an answer's card when a hook holds the close or a quit cuts the hook short, and says when the app made it automatically.
The `settled` wake for a hook's hold says the task stays open, not that the host settled it.
At the launch after a quit cut a hook short, one `settled` wake says the task is still open and that closing it as done asks again.
