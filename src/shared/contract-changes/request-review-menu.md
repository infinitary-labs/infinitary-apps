A merge card for an open pull request can carry a request-review host action, which a view draws as a Request review menu.
The menu reads what it lists with inf:cards:review-menu and sends its picks with inf:cards:request-review, never as a card choice.
show_merge_card takes an optional reviewers list, up to five logins each with one line on why.
A view that does not list this change gets the card without the action.
